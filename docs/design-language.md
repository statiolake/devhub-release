# The design language

One language for every surface DevHub draws. It says what the tokens are,
and, which the language before it did not, **when a line is drawn, where
things align, how tall things are and how a state looks**, each once.

- The pictures: `docs/design/book/index.html` (open it from disk; light and
  dark). Every component with its measurements and states, and the whole
  window composed from them.
- The choices the owner made, each with what was chosen and why:
  `docs/design/book/decisions.html`.
- Why it was rewritten: `docs/design/critique.md`.
- What it takes from other guidelines: `docs/design/references.md`.
- The code changes that bring the app to it, in order:
  `docs/design/implementation-plan.md`. Until those land, this document is
  the target and the app differs from it where that plan says.

The stance is unchanged: **VS Code for structure and completeness** (which
surfaces exist, the roles a token names), **Atom for how a widget is drawn**
(roomy rows, quiet secondary text, a soft selected row), DevHub's colours
from its themes. WCAG AA is a test, not a preference.

It is written once:

| What                                                                                 | Where                                                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| The tokens                                                                           | `apps/desktop/src/shell/styles/tokens.css` (proposed: `docs/design/book/tokens.css`)       |
| The theme's anchors the tokens are written over                                      | `model/themes/theme.ts` `shellPaletteOfTheme` → `ipc/palette.ts` `paletteVariables`        |
| The primitives every surface composes                                                | `apps/desktop/src/shell/styles/macos.css` (proposed: `docs/design/book/components.css`)    |
| The Editor's view colours that are not UI (caret, matches, a diff's grounds, syntax) | `model/themes/monacoTheme.ts`, `editorRoles.ts` (`docs/themes.md`)                         |
| Motion                                                                               | `docs/motion.md` (the rules), `docs/pane-motion.md` (panes); section 11 lists every change |

No surface writes a colour, a type size, a spacing, a radius, a height, a
line or a duration of its own, and no surface restates a state.

## 1. Surfaces and separation

### The one rule

The window is one chrome with cards on it. Every edge is one of four things.
Which one is decided by how the two sides stand to each other, never by
taste or by which file draws it.

| The two sides are…                                           | They are parted by                                                                               | Why                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| **Parts of the frame** (chrome ↔ chrome)                    | **Nothing**: position and space.                                                                 | They are one surface. A line between two parts of it is a cut in one thing.              |
| **A page and the frame, a page and a page** (card ↔ chrome) | The card's **ground and corners**, and the **gap**: `--inset` (8px) of chrome.                   | A pane is an object on the frame. The space around an object parts it; a line would not. |
| **One over the other**                                       | **Elevation**: a ring and a shadow, as one token.                                                | It really is above. A border as well would say it twice.                                 |
| **Parts of one surface**                                     | **Space** first. Between the items of a series that must be told apart, a `--line-soft` divider. | Grouping is proximity. A box around a group that spacing already groups is noise.        |

Two exceptions, both stated:

- **Foreign content.** A web page and an extension's frame have a ground
  DevHub cannot know, so the toolbar over one ends in a `--line`
  hairline, in both themes.
- **Increase Contrast.** A card gains a 1px edge (`--level-edge`:
  transparent, `--line-strong` under `prefers-contrast: more`). It is the
  only thing that changes, and it is one token (VS Code's `contrastBorder`).

### Grounds

Three grounds and a well, all one hue.

| Token       | Ground      | What stands on it                                                                                                        |
| ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--chrome`  | the frame   | Title bar, Sidebar, tab strip, status bar and the body under the panes: **one continuous surface**, nothing drawn on it. |
| `--surface` | the surface | What is read and worked in: every pane's card, Settings' page.                                                           |
| `--raised`  | a float     | Everything that floats. Always with an elevation, never without.                                                         |
| `--sunken`  | a well      | Tool output and code blocks in prose, the person's own message.                                                          |

The frame is one step darker than the surface (0.04 in OKLCH lightness;
near black it is lifted to where a step shows), in light and dark alike. The
step is what makes a card visible, so a guard holds it: no built-in theme
may give a chrome closer to its surface than that.

The Sidebar is the chrome itself, not a card. Only pages are cards.

### The window's edges

| Edge                                                       | Parted by                                      |
| ---------------------------------------------------------- | ---------------------------------------------- |
| Title bar ↔ Sidebar, title bar ↔ strip, Sidebar ↔ strip | nothing: one chrome                            |
| Tab ↔ tab                                                 | space (2px); the current tab's fill            |
| Strip ↔ panes, Sidebar ↔ panes                           | the gap (8px)                                  |
| Pane ↔ pane                                               | the gap (8px), which is also the resize handle |
| Pane ↔ the window's right edge                            | the gap (8px)                                  |
| Panes ↔ the status bar                                    | the gap (8px); the bar is the chrome           |
| A browser's toolbar ↔ its web content                     | `--line` (foreign content)                     |
| The window's outer edges                                   | never a line: the system draws the window      |

There is no structural line in the window.

### Tabs do not join panes

The tab strip is a switcher on the chrome, as workspaces are in a tiling
window manager. The current tab is marked on the strip itself (a fill) and
has no shape that reaches for what is below: a tab may show one pane or
six, and stands in the same relation to each.

### Panes, the gap, focus, the handle

The vocabulary: a **Workspace** has **tabs**; a tab is a tree of **panes**;
a pane shows a **page** (a terminal, an Editor window, an Agent, a browser).
A page is **owned** (固有: it lives in one pane) or **shared** (共有: it has
panes in several tabs).

- **A pane is a card**: `--surface`, `--radius-large` on every corner, no
  border, no shadow; what it shows is clipped to it. A page keeps its own
  `--inset` inside the card, which clears the corner (a 10px corner cuts
  3px on its diagonal); only a fill that runs edge to edge (the current
  line's band, web content) is rounded off.
- **The gap** is `--inset` (8px) everywhere: between panes, and between the
  panes and the Sidebar, the strip, the status bar and the window's right
  edge. It is empty at rest. It is the resize handle: under the pointer
  and while dragged it shows a grip (4 × 32, the accent) and the resize
  cursor.
- **The focused pane**: its card's own edge turns to `--focus-ring`, 1px,
  drawn on the edge outside the card (on the chrome). Nothing else: no
  glow, no shadow, nothing inside the card, so what the page shows does
  not change it. This is the pane's own mark and not the control focus mark (States,
  below: 2px, counted inward), which is unchanged. Only while its tab has more than one pane and the window is key: a
  lone pane shows no focus edge, and a zoomed pane does (Zoom, below).
  Other panes are not dimmed: their carets are hollow (a hairline inside
  the cell, in the cursor's colour), a terminal's and the Editor's alike,
  from one answer to "this pane has the keys" (`shell/window/paneKeys.ts`:
  the document has the focus, and it is inside the pane). That is all a pane
  without the keys says of itself; the status bar shows the focused pane's
  items.
- **The handle** is what the pointer drags to re-lay the panes, and
  carries zoom and close. It is a handle, not a title bar: icons only, no
  title. It is **one element in two sizes**, at the inset (8) from the card's top
  and right edges, `--control-height-small` (20) high, `--radius-small`,
  ground `--raised`, taking no height; its right edge never moves and it
  widens leftward.
  - **At rest it is a mark**, and only when the pane has state; a pane
    with no state shows nothing. The ground at 70% opacity (both themes),
    no elevation, one 12px glyph per state in `--primary`: a stack
    (layers), a shared page, a broadcast (in `--severity-warning`, a
    terminal that receives its tab's broadcast), a zoom (in `--accent`),
    in that order. 20 wide for one state, 36 for two, 52 for three, 68
    for four. It is not pressed.
  - **Near the pointer it is the handle**: opaque, `--elevation-float`,
    glyphs `--secondary`. From the left: the grip (dragged); for a stack,
    the layers glyph with the icon of the page beneath, then back to it,
    then detach; for a shared page, its glyph; for a receiver of a
    broadcast, its glyph (on; a press turns the tab's broadcast off); zoom
    (on while zoomed); close. Small icon buttons (20), each named by its
    tooltip. 60 wide with no state, 134 with a stack, 174 at most.
  - **When**: while the pointer is within 48px of the card's top edge and
    96px of its right edge (or the handle's width plus 24, when that is
    more) and while it stays on the handle; while one of its buttons has
    keyboard focus; on the dragged pane during a drag. Not along the rest
    of the top edge. The same for every kind of pane, an extension's page
    and its web frame included (the frame's script says where the pointer
    is, which the window does not hear).
  - **Over the page**: the handle, the card's edge, the drop mark and the
    dimmed card are the pane's furniture over its content, at
    `--z-chrome`, so nothing a page draws inside (a raised box, a sticky
    heading) covers them.
  - **Motion**: width, the ground's opacity and the elevation over
    `--motion-fast` with `--ease-standard`, both ways; a pane with no mark
    gets the handle from zero width in the same place. Reduced motion: no
    animation.
  - **What it covers**: a terminal's first line (the box spans 8 to
    28px from the card's top), and on the plan whatever node has scrolled
    under it. The mark lies over the last 3 columns (5,
    7), which show through it at 1.9:1 (light) and 2.1:1 (dark): visible,
    not comfortable to read, so this corner never holds essential content.
    The handle hides the last 8 columns (18 with a stack, 20 at most) while
    the pointer is there.
  - **The mark's contrast**: glyph on its ground over the card 16.3:1
    (light) and 8.9:1 (dark); over a terminal's text at its darkest 8.6:1
    and 4.2:1; over a white web page in the dark theme 3.1:1 (the accent
    zoom glyph 3.0:1).
- **A stack is the glance.** A pane holds a stack of pages and shows the
  top one. Alt-click on a file link or a URL opens it over that pane (a
  plain click opens it the ordinary way); `devhub <file>` in a terminal
  does the same over that terminal. Closing (`x`) closes the top page only
  and shows the one beneath; the pane goes with its last page. Detach makes
  the top page an ordinary pane to the right. An Agent never covers its own
  pane by itself.
- **A shared page** is live in the active tab's pane, on every tab change,
  with nothing to press and nothing said: to the page it is a move and a
  resize. A slot exists only when **one tab** holds two or more panes of
  the same shared page. Then the one chosen last is live and each other is
  an empty slot: an outline of `--line` on the chrome, not a card, with the
  empty state naming the page and the live pane. There is no button: the
  whole slot is the press target, and going to it with the keys does the
  same. Closing the live pane returns the page to the most recent remaining
  pane in that tab.
- **Dragging a pane** (by its handle's grip; `shell/pane/paneDrop.ts`).
  A pane has the grip whenever it has somewhere to go: another pane in its
  tab, or another tab. Only a lone pane in a lone tab has none. While it is
  dragged the card left behind dims in its place, a ghost naming it follows
  the pointer, and every place it may be dropped shows the one drop mark
  (`--selection-focused` with a 1px accent edge). Each drop is a `pane`
  command, so the CLI does the same:

  | Dropped on                                  | It does                                       | As a command                                    |
  | ------------------------------------------- | --------------------------------------------- | ----------------------------------------------- |
  | a pane's left, right, upper or lower part   | splits that pane on that side                 | `pane move <pane> <side> --of <other>`          |
  | a pane's middle (the middle third each way) | the two swap                                  | `pane swap <pane> --with <other>`               |
  | within 24 of the tab's outer edge           | takes that whole side of the tab              | `pane move <pane> <side>` (`--tab N`: of tab N) |
  | a tab in the strip                          | goes into that tab, right of its focused pane | `pane move <pane> tab N`                        |
  | the strip's end                             | a tab of its own                              | `pane move <pane> new-tab`                      |

  A tab under the dragged pane for `--motion-slower` is shown, so the
  place inside it is chosen the same way. A pane alone in its tab moves
  too, and its tab closes with it; the strip's end is not offered to it
  (it has a tab of its own), nor its own tab. **A tab dragged out of the
  strip** onto the panes puts all of that tab there, its panes as they
  are: on a pane's part beside it (`pane tab join N <side> --of <pane>`),
  at the tab's outer edge along that side (`pane tab join N <side>`); a
  tab never swaps, so a pane's middle is its nearest side. Along the strip
  the drag is the reorder. A locked tab takes no pane and gives none: the
  drop is refused with the lock's notice, as the command is.

- **Zoom**: the zoomed pane has the body, as a card with the same gap and
  corners. **The focus edge says it**: a lone pane shows no focus edge; a
  zoomed pane shows it, so it reads as the focused pane grown to the whole
  tab. The mark and the handle's zoom button (on; pressing it leaves the
  zoom) say it too. Nothing in the strip changes. Zooming a lone pane does
  nothing.

What the gaps cost, at 1440 × 900 with the Sidebar and the strip (1192 × 826
for panes; terminal cells 7.8 × 18): a lone pane is 1176 × 818 (148 × 44
cells; flush it would be 150 × 45), and each pane of a 2 × 2 layout is
584 × 405 (72 × 21; flush with 1px seams, 74 × 22). In area a 2 × 2 layout
gives 3.9% of the body to gaps.

Default keys, after the prefix ⌘Q: `h` `j` `k` `l` go to a pane; `v` `s`
split, choosing what opens (`V` `S` the same); `c` new tab (`C` the same); `x` close the top page; `z` zoom; `o` the next pane of
the tab; `[` read back through a terminal (Vim's keys, `v` `V` to select,
`y` to copy, `q` to leave); `N` `P` move the tab; `b` the Sidebar; `d`
detach; `,` `.` back and forward. There is no "only this pane".

**Keys: a page gets every key it could want.** A page (a terminal, an
Agent, a conversation, the Editor, a browser tab, an extension's page) is a
whole application, and a key DevHub takes from it is a key its people lose.
So a key of DevHub's that is not specific to the page it is pressed in —
Back and Forward, the panes, the Sidebar, the pickers — is always after the
prefix ⌘Q, and has no second key without it. Without the prefix DevHub binds
only a page's own keys in that page (the Editor's `⌘B` file tree and its
Vim, a terminal's `⌘-` `⌘=` `⌘0` text size, a browser tab's `⌘[` `⌘L` `⌘R`,
a conversation's `⌘F`), a focused control's own (a field's `⌘C`, a list's
arrows, `⎋`), and ⌘Q itself, which no page can have. The list, each with
its reason, is `docs/keybindings.md` "Only the prefix"; a test holds the
defaults to it.

**Bound panes.** Two panes can be bound into one unit: closing one closes
both, they move as one and keep the adjacency they were made with, and the
gap between them still resizes. When one member ends by itself (its
process exits), the partner closes too, unless it refuses (unsaved
changes): then it stays, as an ordinary pane, and the tie is gone. The
first use is an Editor window and its
Markdown preview (the preview follows the window's current buffer; a link
pressed in the preview opens in that window).

- The bond is said in one place: a **tie** across the gap, centred on the
  edge the two cards share. It is the gap's width (8) across, so it touches
  both cards, and `--space-6` (24) along; square ends, no border, no
  shadow. It is the only thing drawn in a gap at rest.
- Its colour is `--bond`, a yellow with this one meaning: 3.4:1 on the
  chrome and 3.8:1 on a card (light), 12.2:1 and 11.5:1 (dark). It is not
  the warning's colour (a warning is its icon on its wash, on a surface,
  never a bare shape in a gap) and not the accent (the keys). The mark is
  an open choice: `docs/design/book/decisions.html` shows it beside a
  neutral and a fused candidate.
- Focus is on the member with the keys, as on any pane; the tie does not
  change. The whole gap still takes the resize press, and its grip is drawn
  over the tie.
- Each member keeps its handle: close closes both (its tooltip says so),
  the grip drags both, zoom zooms that member alone. Dragged, both members
  dim in place, one ghost naming both follows the pointer, and the target
  shows one drop mark. A pair is never parted by a move and nothing is
  dropped between its members.

**A locked tab.** A tab can be locked: its set of panes and their
arrangement are fixed. It cannot be closed and takes no pane; focus moves,
the gap resizes, zoom works; close, split, move and detach do not. The
Orchestrator's Workspace has one: its first tab, with exactly two panes,
the graph and the leader Agent. The other tabs of that Workspace are
ordinary (what the leader opens appears in one of them), so the strip has
its new-tab button as everywhere.

- In the strip the tab has a lock (12, `--secondary`) where the close
  would be: no close cross, at rest or under the pointer.
- A handle in a locked tab holds only what applies: zoom (and a pane's
  state). No grip, no close.
- A refused key (close, split, move) says nothing in words: the tab's lock
  is pointed at for a moment. Its 20 square takes `--wash-strong`, the
  glyph `--primary` and a nudge of 2px left and right, in over
  `--motion-fast`, out over `--motion-fast`, 480ms in all; under reduced
  motion the ground and ink only. A typed command or the CLI still gets
  the refusal as text where it was typed. The rule: a key refused because
  of a state that is shown points at the mark that shows that state.

### Floats

Everything over something else: a picker, the command line, a menu, the
completion menu and its details, a hover, a tooltip, a notice, a dialog.

- One ground inside (`--raised`), parts parted by `--line-soft` dividers.
  Never a band of another ground inside a float.
- One of two elevations outside. `--elevation-float`: at the thing it
  belongs to (menus, completion, hover, tooltip, notice).
  `--elevation-modal`: over the window (picker, command line, dialog). The
  ring is part of the token; a float never also has a border.
- **`--float-width` (440)** is the width a float grows to: a dialog, the
  completion menu's details panel. Every completion menu (the Editor's and
  the command line's) is that wide, whatever its rows say, so a label and
  its detail read whole and the menu does not jump as the rows change.
- **`--float-page-height` (480)** is the one height of a float that holds
  an extension's page (a status item's card, "Status bar"): a page fills
  what it is given and has no height of its own.
- **A scrim only under a dialog**: a question that must be answered. A
  picker has none; it does not stop the person reading what is under it.
- A question inside a conversation is not a float: it is a card in the flow,
  with a `--line` ring and no shadow, because it is over nothing.

### Every line there is

| Token           | Strength | Its one role                                                        |
| --------------- | -------- | ------------------------------------------------------------------- |
| `--line-soft`   | ink 8%   | A divider inside one surface.                                       |
| `--line`        | ink 14%  | The ring of an elevation; an in-flow card; an empty slot's outline. |
| `--line-strong` | ink 26%  | A control's edge when it is stressed: a field under the pointer.    |
| `--focus-ring`  | accent   | Where the keyboard is.                                              |

All 1px, except the focus mark on a control (2px) and the edge of a pane
an Agent acts on (2px). No line is in a severity's colour except a field in
error and the edge of a terminal that receives a broadcast.

**A pane an Agent acts on.** From an Agent's first act on a page in its
turn (a pane or terminal it names or opens with `pane`/`term`, a browser
tab it drives) until the turn ends — a browser tab until the person has the
browser — every pane showing the page has its card's edge in that Agent's
colour (2px, outside the focus edge, which stays inside it) with a glow of
that colour around it (`--space-3` of blur), and the tab holding it a 2px
line in that colour along its foot with the same light rising from it
inside the tab, whose description names the Agent (〜 が操作中). An
Agent's colour is one of the group colours (`--group-1` … `--group-6`),
chosen by its number, so it is one colour wherever it acts. The colour
says which Agent; the glow says that an Agent acts: a tab group's line is
flat and never glows, so the two are not taken for each other
(statiolake/project-items#276). Nothing pulses: the glow comes and goes
with the edge's own transition. One fact draws both
(`AppModel.touchPage`; `PaneApp.tsx` `toucher`), for terminals, browser
views and Editor windows alike.

The Orchestrator's plan has lines of its own, because a node's edge is how
the graph is read from across the pane. They are these and no others, each
with its one width, and nothing outside the plan uses them:

| Line            | Drawn as                                                                            | Its one role                                                        |
| --------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| The pinned edge | 1.5px `--pinned`, inside the node's box                                             | A pinned task. Always drawn, over every other edge, selected or not |
| The asking edge | 1px accent inside the box, with a 3px `--selection-focused` ring outside it         | A task that asks the person                                         |
| The ripple      | a 2px accent ring going out from the asking node's outline (Orchestrator plan)      | The same, in motion                                                 |
| The unread edge | 1px dashed `--line-strong`                                                          | A task whose cards are not read yet                                 |
| The gate's line | 1px `--line`, no fill                                                               | A gate                                                              |
| A dependency    | 1.25px `--line-strong` with an arrowhead; 2px accent for the node under the pointer | An edge of the graph                                                |

Outside these, no dashed line (the status vocabulary's dashed ring is a
mark's shape, not a line), and no 1.5px or 3px rule.

## 2. Space and layout

### The scale

`--space-1` … `--space-8`: 4, 8, 12, 16, 20, 24, 32. Outside it only 1px (a
line) and 2px (a focus mark; the gap between two tabs or two rows).

### Two alignment lines

In every region, **boxes start at the inset** (`--inset`, 8) and **ink
starts at the gutter** (`--gutter`, 16 = the inset plus a box's own 8 of
padding).

- A Sidebar row's hover shape and a tab's shape start on the inset of their
  regions. The Sidebar's glyphs and the strip's icons start on the gutter.
  So do the status bar's words, a conversation's text, Settings' labels.
- The **label line** is one glyph and one gap further (16 + 16 + 8 = 40):
  Sidebar labels, tab labels, a child row's glyph.
- A terminal's cells are boxes: the grid starts at the inset from every
  edge of its pane.
- **A float's inset.** Inside a small float the same rule holds one step
  smaller: the list is padded `--space-1`, so boxes start at 4 and content
  at 12 (`--space-3`) from the float's edge, on both sides. Everything in
  the float keeps those two lines: a heading's text and a row's glyph box
  start on the left one; a row's keys or mark and a heading row's button
  end on the right one. A menu, a completion list, its details, the notice
  history and a notice all follow it. A dialog, which holds no list, is
  padded more (`--space-5`).
- **The picker's inset.** The picker is a panel the size of a page, so it
  keeps the frame's own two lines, not a menu's: boxes at the inset (8),
  ink at the gutter (16), the label line at 40. Its question's text, its
  input's glyph, a heading's text, a row's glyph box, the preview's text
  and the foot's first keycap start on the one left line (16); what is
  typed and every row's label start on the label line; the count, a row's
  keys or mark and the foot's last word end 16 from the right edge.

### Insets, once

Each kind of surface has one inset and each kind of box one padding; a
component never chooses its own.

| Surface                                                   | Boxes start at | Ink starts at |
| --------------------------------------------------------- | -------------- | ------------- |
| The frame (title bar, Sidebar, strip, body, status bar)   | 8              | 16            |
| A card (a pane's page)                                    | 8              | 16            |
| The picker and the command line (a panel with a list)     | 8              | 16            |
| A float with a list (menu, completion, notice history)    | 4              | 12            |
| A float without a list (notice, details, an in-flow card) | 12             | 12            |
| A dialog                                                  | 20             | 20            |
| A one-line chip (a tooltip)                               | —              | 8 (4 above)   |

| Box               | Height  | Padding                                | Inside                                             |
| ----------------- | ------- | -------------------------------------- | -------------------------------------------------- |
| Row               | 28 / 44 | 0 by 8                                 | glyph box 16, 8 to the label                       |
| Tab               | 28      | 8 before, 4 after                      | icon 16, 8 to the label, close a 20 box            |
| Tab inside a page | 20      | 8 before                               | icon 12, 4 to the label, close a 20 box            |
| Button            | 24      | 0 by 12 (chip, quiet in a bar: 0 by 8) | a glyph 4 from the word                            |
| Icon button       | 24 / 20 | none                                   | glyph 16 / 12 centred both ways                    |
| Field             | 24      | 0 by 8                                 | a 12 glyph 8 from the text                         |
| Bar (38, 36, 24)  | —       | 0 by 8                                 | controls centred; 4 apart; a field 8 from the rest |
| Keycap, badge     | 20 / 16 | 0 by 4                                 | text centred                                       |

A glyph is centred in its box and boxes are what align. Text in a row or a
bar has equal room above and below. Two sizes of text on one line are
centred on the same line height. The right edge mirrors the left: whatever
ends a row, a bar or a float ends on the same line as what starts it. The
handle, a section's actions and a row's accessory all end at the row's
padding.

### Heights

Every bar and row is its text's line height plus twice a padding from the
scale. Nothing is given a height of its own.

| Token                    | Height | = line + padding | What                                                           |
| ------------------------ | ------ | ---------------- | -------------------------------------------------------------- |
| `--titlebar-height`      | 38     | the platform's   | The title bar (the lights are centred in it).                  |
| `--strip-height`         | 36     | 28 + 8 under     | The tab strip (a tab and the gap under it); a page's toolbar.  |
| `--row-height`           | 28     | 20 + 2 × 4       | A row of any list; a tab; the Editor's path line; a tool row.  |
| `--row-height-double`    | 44     | 20 + 16 + 2 × 4  | A row with a second line; the picker's input.                  |
| `--control-height`       | 24     | 20 + 2 × 2       | A button, a field, an icon button in a bar.                    |
| `--control-height-small` | 20     |                  | An icon button inside a row or a tab; a status item; a keycap. |
| `--statusline-height`    | 24     | 16 + 2 × 4       | The window's status bar.                                       |

**One density.** Every list has the same row height. If a compact density
is wanted it is one switch that sets `--row-height` to 24 and
`--row-height-double` to 40 for every list at once, and nothing else.

### Shape

| Token             | Radius | For                                                                                                                                                                                                                                                            |
| ----------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--radius-small`  | 4      | A small button and a small icon button, a checkbox, a keycap, an item link, a status item, an inner tab, a mark's ground, a mark in running text (inline code, a skill), a row in a list padded 4 (a menu, the completion menu), a float over code, a tooltip. |
| `--radius-medium` | 6      | A row, a control (a button, an icon button, a field, a select, a segment), a tab, a menu, a hover, a well inside a card (a tool's body, a code block, a table, a picture).                                                                                     |
| `--radius-large`  | 10     | A panel: a pane, a picker, a dialog, a notice, a card, the composer, the person's message, a float that holds any of them.                                                                                                                                     |
| `--radius-pill`   |        | A badge, a flag, a place chip, a switch, a status mark, a dot, a pin, a meter's track and fill, a scrollbar's thumb, a drop line.                                                                                                                              |

A kind takes its step wherever it stands; no sheet and no code writes a
radius that is not one of these four (`0` and `inherit` aside), and a
shape that is a circle or a capsule is `--radius-pill`, never `50%` or a
half-height.

**Nesting.** A shape inside another is never rounder than its container.
Where the padding between them is less than the outer radius, the two
corners sit together and the inner radius is the outer less the padding,
taken down to the nearest token (a well, 6, in a card, 10, padded 4). Where the padding is the outer radius or
more, the corners no longer sit together: the inner shape takes its own
radius from the table, still never above its container's. The sum applies
to containers (a card in a float, a well in a card, the composer in the
details), not to rows: a row is `--radius-medium` wherever its list is
padded by the inset or more (a card, the picker), and `--radius-small` in
a list padded 4 (a menu, the completion menu). A pill is a form of its own
and is outside this rule. So a float that holds a card or
the composer (both `--radius-large`) is itself `--radius-large`: the
Orchestrator's details, a notice, a dialog; a `--radius-medium` float (a
menu, a hover) holds only rows, controls and text. A pane is a card and is
`--radius-large`; a region of the window that is not a card (the Sidebar,
the strip, the title bar, the status bar) is never rounded. A ground that
is flush to its container's edge takes the container's corner there (it
inherits it, or the container clips it) and is square on its other sides:
the Sidebar's float over the window's left edge, a page under its
toolbar, a meter's fill in its track.

**Rounded shapes never touch.** Two rounded shapes are either one inside
the other with the nesting above, or apart: a rounded shape is never
flush against another's rounded edge, side by side or one inside the
other at padding 0. A list of rounded rows is padded (by `--space-1` in a
menu, the inset in a card), so no row's corner meets its container's;
two floats side by side (the completion menu and its details) stand
`--space-1` apart; a mark inside a row (the completion's kind) is smaller
than the row, clear of its edges. Only a ground flush to its container
(above) shares its edge, and it takes that corner.

### Measure

Prose is never set wider than `--measure` (720): a conversation's column,
Settings' form and a dialog's text are centred columns of at most that
width with the gutter either side. A terminal and the Editor fill their
pane.

## 3. Type and icons

Two roles, one scale.

- **UI** (`--font-ui`, the system font): everything DevHub says.
- **Code** (`--font-mono`): text the person wrote or that keeps its
  columns. On the Editor's surfaces it is the Editor's font; elsewhere the
  terminal's. Every code-role rule sets `text-autospace: no-autospace`.

| Token            | Size / line | For                                                              |
| ---------------- | ----------- | ---------------------------------------------------------------- |
| `--text-heading` | 20 / 28     | A page's heading.                                                |
| `--text-title`   | 15 / 20     | A dialog's title; what is typed into a picker.                   |
| `--text-body`    | 13 / 20     | The UI's text: every label, row, button, prose.                  |
| `--text-small`   | 12 / 16     | A row's second line, a status item, a detail, code inside prose. |
| `--text-caption` | 11 / 16     | A section heading, a badge, a keycap, a tooltip.                 |

Line heights are tokens (`--leading-tight` 16, `--leading` 20,
`--leading-heading` 28) so that heights land on the grid. Monospace text
is the exception: `--leading-code` is the terminal's line height
(`terminal_line_height`, as a multiple of the font size), so a block of
code in a page reads at the rows of the terminal and the Editor.

- **Three weights, three meanings.** Regular: text. Medium: a button's
  word, a summary. Semibold: a title, a section heading, matched
  characters, a count.
- **A weight says what a text is, never the state it is in.** Selected,
  current, under the pointer, focused or unread, an item measures what it
  measured at rest: no state changes a weight, a size, a face or a
  spacing of type. A heavier label is wider, so a tab grew when it was
  switched to, the tabs after it moved, and a title that was cut was cut
  at another letter. Those states are said by the ground, the ink and a
  mark (the table in "States"), which take no room. Guarded
  (`designLanguage.test.ts`, "no state changes what an item measures").
- **Two inks carry text**: `--primary` and `--secondary` (4.5:1 on both
  grounds, tested). `--tertiary` is for marks, placeholders and what is
  unavailable; never a sentence.
- **No upper-casing and no letter-spacing.** A heading in Japanese has no
  capitals. Hierarchy is size, weight and ink.
- The phone's page adds the touch screen's own (`--text-touch` 16,
  `--text-touch-title` 17, `--touch-target` 44), unchanged.

**Icons**: codicons (the copy Monaco ships; licence below), DevHub's own
marks for what is DevHub's, Octicons for GitHub's states; in `currentcolor`,
tinted only by a severity or a status. `--icon-size` (16) for a row's glyph,
a tab's icon, an icon button in a bar, always in a 16 column so labels align
whatever the glyph. `--icon-size-small` (12) for a mark inside a control: a
tab's close, a twisty, a status item's icon, a path's separator. A glyph
that leads a row is `--secondary`; the label carries the emphasis.

## 4. Colour

A theme is a terminal palette (`docs/themes.md`). DevHub derives **nine
anchors** from it and writes everything else as a relation to them, so a
theme, light or dark, and Increase Contrast reach every token.

| Anchor                                           | Role                                                                | From the theme                                   |
| ------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------ |
| `--surface`                                      | the ground content is read on                                       | the background                                   |
| `--chrome`                                       | the frame                                                           | the background moved 0.04 in OKLCH lightness     |
| `--primary`                                      | the ink; every other ink, line and wash is it at a strength         | the foreground                                   |
| `--accent`, `--accent-ink`                       | where the keys are; a link; the primary button; what is drawn on it | blue, at 4.5:1                                   |
| `--severity-error`, `-warning`, `-info`, `-hint` | the four severities                                                 | red, yellow, blue and the comment colour, at 5:1 |

| Role            | Tokens                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| Grounds         | `--chrome`, `--surface`, `--raised` (surface + 7% white), `--sunken` (ink 5% on surface)                              |
| Ink             | `--primary`, `--secondary` (66%), `--tertiary` (38%)                                                                  |
| Lines           | `--line-soft`, `--line`, `--line-strong`, `--level-edge`                                                              |
| States          | `--wash` (ink 6%), `--wash-strong` (12%), `--selection` (ink 10%), `--selection-focused` (accent 18%), `--focus-ring` |
| A button's fill | `--fill` (ink 10%), `--fill-hover` (15%), `--fill-pressed` (20%)                                                      |
| Severity        | `--severity-<s>` and its wash `--severity-<s>-wash` (10%)                                                             |
| Status          | `--status-working`, `-waiting`, `-idle`, `-done`, `-error`                                                            |
| Bond            | `--bond`: the tie between two bound panes, and nothing else                                                           |
| Tab group       | `--group-1` to `--group-6`: a tab group's chip and the line under its tabs, inside a page's row of tabs; never alone  |
| Over a web page | the `--over-page-*` set, the same in both appearances                                                                 |

**A colour means one thing.** The accent says where the keyboard is and
what is on. A severity says something is wrong: one error is one red
everywhere (a squiggle, a gutter sign, an inline diagnostic, a failed tool,
a notice's mark, a destructive button), with its icon
(`.mac-severity-<s>`: a codicon, never a letter, a box or a word). A status
says what a page is doing. The bond's yellow says two panes are one. No surface, row or border is coloured for any
other reason.

### Changes to `tokens.css`

| Change     | Tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                | Why                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Delete** | `--canvas`                                                                                                                                                                                                                                                                                                                                                                                                                                            | Same value and role as `--chrome`.                                                             |
| **Delete** | `--edge`, `--edge-highlight`, `--ink-edge`                                                                                                                                                                                                                                                                                                                                                                                                            | A fourth line strength with no role of its own.                                                |
| **Delete** | `--elevation-0`…`-3`, `--elevation-1-shadow`, `--elevation-2-shadow`, `--float-shadow`, `--float-shadow-near`, `--float-shadow-far`, `--float-shadow-filter`, `--shadow-raised`, `--shadow-dialog`, `--shadow-soft`, `--shadow-mid`, `--shadow-deep`, `--material-float`, `--material-blur`, `--focus-edge`                                                                                                                                           | Two elevations replace them.                                                                   |
| **Delete** | `--radius-tag`, `--float-radius`, `--radius-row`, `--radius-control`, `--radius-panel`, `--radius-card`                                                                                                                                                                                                                                                                                                                                               | Six names for three sizes.                                                                     |
| **Delete** | `--text-micro`, `--float-header-font-size`, `--float-header-font-weight`, `--line-height-ui`                                                                                                                                                                                                                                                                                                                                                          | Off the scale.                                                                                 |
| **Delete** | `--waiting`, `--row-glyph-ink`, `--disabled-ink`, `--selection-inactive`, `--ink-selection-inactive`, `--float-band-inset`, `--float-pad-block`, `--scrim-strong`                                                                                                                                                                                                                                                                                     | Aliases and one-off lengths the scale and the roles already say.                               |
| **Delete** | The Sidebar's layout tokens (`--sidebar-row-inset`, `--sidebar-text-inset`, `--sidebar-tree-line`, `--sidebar-tree-gap`, `--sidebar-agent-*`, `--sidebar-glyph-*`, `--sidebar-row-gap`, `--sidebar-section-gap`, `--sidebar-scroll-inset`, `--sidebar-edge`, `--row-pad-block`) and both density blocks                                                                                                                                               | The Sidebar's row is the one row.                                                              |
| **Rename** | `--select-wash` → `--selection-focused`; `--inset-toolbar-height` → `--titlebar-height`                                                                                                                                                                                                                                                                                                                                                               | Named for the role.                                                                            |
| **Add**    | `--inset`, `--gutter`, `--strip-height`, `--row-height-double`, `--control-height-small`, `--statusline-height`, `--group-1` to `--group-6`, `--field`, `--field-hover`, `--field-disabled`, `--measure`, `--leading-tight`, `--leading`, `--leading-heading`, `--level-edge`, `--fill`, `--fill-hover`, `--fill-pressed`, `--elevation-float`, `--elevation-modal`, `--radius-small`, `--radius-medium`, `--radius-large`, `--bond`, `--float-width` | What were literals in each sheet.                                                              |
| **Change** | `--chrome` step 0.03 → 0.04; `--tertiary` 30% → 38%; `--selection` 14% → 10%; `--icon-size-small` 14 → 12; `--row-height` 26/30 → 28; `--sunken` black 11% → ink 5%; severity wash 8% → 10%                                                                                                                                                                                                                                                           | The step must be seen; placeholders must be legible; selection sits between hover and pressed. |
| **Keep**   | The anchors' derivation, the inks, the accent, the severities, the status set, the three lines, the washes, `--space-*`, the type sizes and weights, `--control-height`, `--sidebar-width`, `--scrim`, `--pinned`, `--managed-tint`, `--thumb`, `--ink-on-strong`, motion, z-index, the over-page set, the touch sizes                                                                                                                                |                                                                                                |

About 190 declarations become about 80.

## 5. States, once

Each state is one treatment, the same on every component. A component does
not restate them: it is a hit target (one rule in the primitives) and takes
them from there.

| State    | Treatment                                                                                                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rest     | No ground of its own: its container's.                                                                                                                                                                                     |
| Hover    | `--wash`; a button: `--fill-hover`. Pointer only.                                                                                                                                                                          |
| Pressed  | `--wash-strong`.                                                                                                                                                                                                           |
| Selected | `--selection`. A tab too, its label in `--primary`. Never a weight.                                                                                                                                                        |
| Current  | `--selection-focused`: the selected row of the list that has the keyboard; a control that is on (with the accent as its ink).                                                                                              |
| Focused  | The element's own edge turns `--focus-ring`: 2px counted inward from its box (its border, if it has one, and 1px inside it). No offset, no gap, no change of size. Keyboard focus only; a field whenever it has the caret. |
| Disabled | `--tertiary` ink, no ground, no hover. Never the whole thing faded.                                                                                                                                                        |
| Busy     | The spinner (12, `--status-working`) in place of the glyph or the mark. Nothing else changes.                                                                                                                              |
| Error    | The severity's mark. A field: its edge and the note under it in the error's colour.                                                                                                                                        |
| Unread   | An accent dot (8). Never a weight.                                                                                                                                                                                         |
| Dragged  | 60% opacity; a 2px accent edge where it will land.                                                                                                                                                                         |

**Focus, selected and hover are three things.** Hover says the pointer is
here and changes the ground (`--wash`). Selected says this one of the set is
chosen, stays when the keys leave, and changes the ground (a fill). Focused
says the keys go here and changes the edge only; the ground keeps saying
hover or selected. There is one focus mark for a button, a field, a row, a
tab and a chip, so they read as one family. A pane's focus edge is not
this mark: it is the pane's own (1px, on the chrome outside the card;
Panes, above), because a pane is not a control. Nothing is ringed
from outside: no outline at an offset, no glow. The accent edge reaches
7.6:1 on the surface and 6.7:1 on the chrome in DevHub Light, 9.6:1 and
10.1:1 in DevHub Dark (3:1 is what a focus mark needs). On a button whose
fill is the accent or the error colour the same edge is drawn, and a 1px
gap of the ground's colour is cut inside it so that it shows (Controls).

So: the selection is neutral where the list is not where the person is
typing, and the accent's wash where it is. The Sidebar, a picker, the
completion menu and a menu all follow that; there is no "source list
selection" and "picker selection".

## 6. Content

Every surface says what the person needs in order to act: necessary and
sufficient. Nothing is there to fill space or to document the system.

- **Say what the person needs to act, and stop**: what happened, what it
  means for them, what they can do. A line that can go without changing
  what they would do, goes.
- **One audience: the person at the screen.** No instructions for another
  reader: no CLI form of the same answer, no ids, no internal codes
  (`retired_key`, `unknown_command`, `keybindings[4].command`), no
  transport prefixes, no key paths. Agents and scripts have their own way
  in (a question is found through `pane asks`); it is not printed on the
  person's screen.
- **Do not restate what the screen shows**: no second line that repeats the
  label, no hint that repeats the field's name, no title that repeats the
  button.
- **One sentence per fact**, said once, in one place.
- **The action's words are on the button** ("Close and stop it", not
  "OK"). The text above does not explain the buttons.
- **A second line earns its place** by telling two things apart or adding a
  fact the first cannot hold. Otherwise the row has one line.
- **The same thing has the same words everywhere**: Workspace, tab, pane, page; owned and shared.

| Surface                    | Says                                                                 | Never                                                         |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------- |
| A question                 | The question as its title; the one consequence; buttons that name it | Ids, the CLI's form, a sentence about the buttons             |
| A notice                   | What failed, why in the person's terms, the one thing to do          | An internal code, a transport prefix, the fact twice          |
| An empty state             | What this is, one fact, the action                                   | A paragraph restating the title and describing the button     |
| A picker row's second line | What tells equal titles apart                                        | The kind the icon already says; an id                         |
| A settings row             | The label; a sentence only where it adds what the label cannot       | The key path, the type, the default, where else it can be set |

## 7. Components

Each is one primitive in one place. A second widget for the same job is a
defect (CLAUDE.md). Measurements are in the book; what follows is the rule.

### The row

One row for every list: the Sidebar, a picker, a menu, the notice history,
Settings' sections, a conversation's tool rows.

- `--row-height`, or `--row-height-double` with a second line;
  `--radius-medium`; padded `--space-2`; parts `--space-2` apart.
- In order: the **glyph** (16, in a 16 column, `--secondary`); the **label**
  (`--text-body`, `--primary`); under it the **second line** (`--text-small`
  on a 16 leading, `--secondary`); at the end the **accessory** (a status
  mark, the spinner, a badge, keys, a time: `--text-small`, tabular
  figures); then **actions** (small icon buttons), shown under the pointer
  or with the keys.
- A list never mixes one-line and two-line rows.
- A child row is indented by one glyph and one gap (24). No connector lines and no tree guides: the indent says the level.
- An unavailable row is `--tertiary` and says why on its second line.
- Matched characters are `--weight-semibold` in the accent, in both lines.

**Two-line rows are the norm in pickers**: the title, and its English title
beneath. The glyph and the keys are centred on the row.

### Sidebar

- On `--chrome`, `--sidebar-width`, padded by the inset; rows 2px apart. No
  line on any edge.
- A section has a **heading** (`--text-caption`, semibold, `--secondary`, a
  row tall, `--space-3` above) and the section's actions are **on the
  heading's row**, at its end. Never in the air between rows.
- A Workspace's second line is its branch or host. One mark at the row's
  end: what its pages are doing (a status mark, from the one vocabulary)
  or how many (a badge).
- The selection is `--selection`; `--selection-focused` while the keys are
  in the Sidebar.
- With nothing open: one sentence on the label line, `--secondary` at
  `--text-small`.
- **Compact mode's float** (the rail grown over the content) is a card
  square on three corners: its leading side stands on the window's edge
  and its top against the title band, so only its foot's trailing corner
  is `--radius-large`.
- **The Orchestrator's work** is under its row, in one column with no
  headings: each Workspace it manages as the one row, its Agents under it
  one level in, as anywhere else in the Sidebar.
- **Usage is pinned at the Sidebar's foot**, one line per provider in use:
  its name, a 3px track (`--wash`, filled in `--secondary`) and the share
  used, at `--text-caption` in `--tertiary`, tabular figures. Near the
  limit (75%) the fill and the share turn to the warning's colour, at it
  (90%) to the danger's — the one rule every usage meter keeps (the
  tooltip's bars, the context under the composer). Everything
  above it (the Orchestrator and its work, Scratch, the Workspaces) is one
  scrolling list that fills the rest of the height. A list longer than
  that scrolls under the foot, which then has a `--line-soft` divider
  above it; the foot never scrolls and never shrinks.

### Title bar

- `--titlebar-height` on `--chrome`, padded by the inset; no line under it.
- The lights; then Sidebar, Back, Forward (icon buttons, 24, `--space-1`
  apart); the title centred in the room between (`--text-body` semibold,
  cut in its head first); then the bell and Keep awake.
- A control that is on is **lit**: `--selection-focused` under the accent,
  its count or word at `--text-caption` semibold beside the glyph. A control
  with a word loses the word, not the glyph, when the bar is short of room.

### Tab strip and tab

- The strip: `--strip-height` on the chrome, padded by the inset, tabs at
  its top 2px apart; the 8px under them is the gap to the panes. No line
  under it or between tabs. **The strip is there with one tab too**, so
  that opening a second tab does not move and resize every pane.
- A tab is the one row laid sideways: `--row-height`, `--radius-medium`, 96
  to 220 wide, padded 8 before and 4 after. The icon (16: the kind of its
  focused page), the label (`--text-body`), a detail (`--text-small`, what
  tells two equal labels apart), then the close (the small icon button),
  seen on the current tab and under the pointer.
- **The current tab** is filled with `--selection`: the neutral selection,
  because the keys are in a pane, not in the strip.
- **Unsaved**: a dot (8) where the close is, until the pointer is on it.
  **Busy**: the spinner in place of the icon. **Unread**: an accent dot
  before the close. These are the Sidebar's marks; tabs have no vocabulary
  of their own. The one fact that is a tab's alone, that it broadcasts
  (Terminal pane), is the broadcast glyph (12, the warning's colour) before
  the close.
- **Overflow**: details leave, tabs narrow to 96, then the tabs furthest
  from the current one leave into a count at the strip's end that opens the
  picker on the tabs. The current tab never leaves.
- **A locked tab** shows a lock where the close would be.
- New tab is the icon button directly after the last tab, on the tabs'
  centre line; pressed, it is the prefix's `c` (the picker on what opens
  there). Nothing in the strip says zoom.
- **Reordering**: a tab is dragged along the strip (and moved by `N` and
  `P`). It dims in its place (the Dragged state) and a 2px accent bar
  shows where it would land; the others do not move until it is dropped.
  A pane dragged onto a tab gives the whole tab the drop mark.
- Kinds are not sections: a terminal, an Editor window, an Agent and a
  browser are pages, and any of them can be in any tab.

### Status bar

**There is one status bar, and it is the window's.** A status line inside
a split pane is short, sits at a different height in every pane and is
read against whatever that pane shows; one bar is always in the same
place. Each page registers its items, and the bar shows the items of the
page that has the keys. No pane has a status line of its own and no page
draws a bar at its top. What is true of the window stays in the title bar:
DevHub puts no item of its own in the status bar.

- **Place**: the window's foot, across the pane area (to the right
  of the Sidebar, which keeps its own foot), on the chrome. It is a line of
  the frame, as the strip is over the cards: no ground of its own, no line,
  no corners. `--statusline-height` (24), padded by the inset, so the first
  item's box starts on the cards' left edge and the last ends on their
  right edge, and ink starts on the gutter.
- **Vertical**: 32 from the lowest card's bottom edge to the window's,
  never 8 + 24 + 8, and the bar (24) is centred in that band: 4 under the
  cards and 4 over the window's edge, so it does not hug the edge. An
  item's box (20) is 2 inside the bar; its text line (16) is 4 inside.
- **One centre line**: every item, and every part of an item (its icon,
  its word, its count, the mode's word), is centred on the bar's one line.
  The item is one line box on `--leading-tight`; an icon is a box of the
  small icon's size with its glyph centred in it. No item and no part has a
  margin or an offset of its own (`shell/statusBar/statusBar.css`).
- **Always there, at one height.** The bar is present whatever has the
  keys, so no pane ever changes size when the keys go from one kind of page
  to another. A page with no items leaves it empty chrome.
- **Which page**: the top page of the pane that has the keys. While the
  keys are in the Sidebar, a picker, a dialog, a menu or the bar itself, it
  keeps showing that pane's items: it is the pane that gets the keys back.
  A window that is not key shows the same items, undimmed. A window with
  no pane shows none. Settings has no bar; on the phone's page the bar is
  a sheet (below).
- **What a page registers**: items, each `{ id, side, order, icon?, text or
count, tone?, tooltip, press? }`. **The left says what the page is and
  its state; the right holds where the caret is, what the content is, and
  the page's switches and options.** `side` is `left` (a mode, a title, a
  branch, the counts that call the person) or `right` (problems, position,
  language, a connection; a toggle, a choice of mode). A switch or an
  option is never on the left: it is something the person sets, not
  something the page says, and at rest it is quiet (`--secondary`, no
  ground), lit only while it is on. `order` counts from the outer edge. A page updates its items as its state
  changes and does not know whether they are shown. It is one mechanism
  for every kind of page: DevHub's own and, with extension API 5, an
  extension's.
- **The mode is first on the left**, on every page that has modes: one
  slot with one look (`--primary` medium, no ground of its own). The
  Editor's mode and a terminal's are the same item, and an extension's
  page that has modes puts its mode there. A page without modes starts
  with its next item. The words are the app's names for the modes.
- **An item** is an icon and a word or a count, or a word alone:
  `--text-small`, `--secondary`, 20 tall, padded `--space-2`,
  `--radius-small`, items `--space-1` apart. A count's figures are
  `--primary` semibold, tabular. Its icon is a glyph (12), a status mark,
  or a disc (8) for a mode or a connection. A state is its icon and tone,
  never a sentence; the tone colours the icon alone, and the words stay in
  the two inks (a status colour as text falls under 4.5:1 on the wash in
  DevHub Light). Details are the item's tooltip, which is required and is
  its name for a screen reader.
- **Pressing** runs the item's command, typically one that opens the
  picker. Its states are the hit target's: the wash under the pointer, the
  strong wash pressed, the focus edge with the keys; an item with no
  command has none. An item that is on or off is a toggle (a switch); on,
  it is lit as every control that is on (`--selection-focused` under the
  accent). A small set of exclusive choices (a run mode of three) is
  one item that shows them all: the segmented control (`mac-segmented`),
  each choice 20 tall on the items' centre line, the one in force filled,
  one press to choose another; the item's tooltip names the set and each
  choice's says what it does. Where a page shows more than one set, each
  is led by its glyph (the kind it is about), so two sets that share a word
  (Off) read apart. It is for two to four short words; a longer
  set is one item that opens the picker. A session's settings are not the bar's: an
  Agent's model, effort and permission mode, and how full its context is,
  are what the next message is sent with, so they stand together in the
  composer, in every pane. Three reasons, one rule: a conversation is
  also drawn where there is no bar (the phone's page); the bar shows only
  the pane with the keys, and a pane's permission mode must be read in a
  pane without them; and a setting shown alone in the bar, apart from the
  two it is chosen with, reads as arbitrary. So all of a session's
  settings are in the composer and none is in the bar; what a
  conversation registers is its view and routing switches (hide the
  leaders' reports, hold the Orchestrator's instructions). What a
  Workspace lets its Agents do with the terminals
  (statiolake/project-items#239) is the Workspace's, one fact for all its
  Agents, and its switch stands where the terminals have the keys: a
  terminal's page registers it (#312), its choices the most an Agent may
  do first (#309). What an Agent may do with the browser is that Agent's
  own, so it stands on the Agent's page (its conversation or its
  terminal): one item, the browser's glyph and the grants in a word,
  whose card is a menu of checked rows (below). A tooltip or an item's own card hangs over the item, `--space-2`
  above the bar.
- **An item's card** is the bar's one popover (`StatusItem.card`,
  `StatusBar.tsx`): DevHub's own (GitHub's on the Orchestrator) and an
  extension's page (a server that declares `statusPage`) are the same
  card. It is `--raised` with `--elevation-float` and `--radius-medium`,
  `--space-2` over the bar, hung from its item's edge on the item's side
  of the bar's middle (right of it: the card's right edge on the item's
  right edge, growing left; left of it, the other way), so it never runs
  off the bar. Its **tail** is the card's ground, `--space-3` across and
  `--space-2` deep, filling the gap down to the bar with its point over
  the item's middle: what the card is of is read without looking for it.
  A card of independent on-or-off choices (an Agent's browser grants) is
  the menu of checked rows (`CheckMenu`, `shell/components/CheckMenu.tsx`):
  a heading saying what the rows are of, then one row each, its check in
  the glyph box, its effect as the second line; one press checks or
  unchecks one, and the card stays open. The auto actions' menu is the
  same rows in its own float. An extension's page in it is one size, `--float-width` by
  `--float-page-height` (440 by 480), never more than the window has room
  for over the bar, and wears the card's corners; DevHub draws the card,
  the page inside is the extension's, as in its pane. **One card at a
  time**: another item's replaces it. A press on its item opens it and
  the next closes it; Escape (before anything in the card hears it) and a
  press anywhere else close it, as does the keys going elsewhere. Opened,
  it **takes the keys** (its first control, or the page); closed by
  Escape or its item it **gives them back** where they were, and closed
  by a press elsewhere it leaves them where the press put them. It fades
  in at `--motion-fast`.
- **Short of room**, an item leaves whole, never cut in a word: the last
  of the left, then the first of the right, alternately. The first item of
  the left never leaves.
- **The hint** is the one thing in the bar that is not a page's: where the
  link under the pointer leads (or the link the keys are on). The items
  are the keys', the hint is the pointer's: it is shown whichever pane has
  the keys, since the pointer may be on a link in another pane, and it
  changes no item. Its place is the room between the two sides: it starts
  after the last item of the left, on the bar's centre line, in
  `--secondary`, and never reaches the right's first item, so no item moves
  or leaves for it and the bar's height is the same with it and without.
  Short of room it is cut in its middle with an ellipsis: an address keeps
  its scheme and host and its last characters, a path its end. It says the
  destination the link carries, never the link's words, and an address is
  written as the system takes it (its scheme and host first, the host in
  ASCII), so a link whose words name one place and whose address is
  another is seen before the press; a file is its path as DevHub writes
  paths, with its line. It is display only: it takes no press and no
  keys, and a screen reader reads the link itself. It comes with the
  items' fade and leaves with the leaving fade. Every link has it by one
  mechanism: a link of the document by being a link
  (`shell/statusBar/linkHint.ts`), a terminal's link and a browser page's
  link by setting it (`setStatusHint`).
- **The keys**: the bar is a toolbar named for the page it shows, one stop
  for Tab; a command puts the keys on its first item, Left and Right move
  between items, Escape gives the keys back to the pane. It is not a live
  region: a change the person must hear is a notice.
- **Contrast**: item text on the chrome 5.0:1 in both built-in themes (4.7
  and 4.9 on the wash, 4.5 and 4.6 pressed); a lit toggle 5.0:1 and 7.3:1;
  the weakest status mark, pressed, 3.5:1.

What each kind of page registers is said with that page, below.

### Picker and command line

**There is one picker.** Everything a person chooses from a list with the
keyboard is it: the palette, files, buffers and grep, tabs, Agents,
Workspaces, a page's or an extension's quick pick, a question's
options, the command line. Only two things differ between uses: the entry
(which key or command opens it, with which source) and where the result
goes. It is a component of the shell, not of the Editor or of a page.

- **Where**: a float over the window's body, centred, hung `--space-2`
  under the title bar. `--raised`, `--radius-large`, `--elevation-modal`.
  No scrim; a press outside it closes it. While it is open the pane that
  had the keys shows no focus edge.
- **One width.** Every picker is 960 (`--picker-width`), with a preview
  or without: room for a preview beside the list is set aside from the
  moment it opens, whether or not one ever comes, so neither rows read
  later nor a preview that comes partway (or never) widen or narrow it
  (what does not fit wraps, is cut or scrolls inside). With a preview the
  list is 400 and the preview the rest, parted by a soft divider; without
  one the list takes the width. Never wider than the window less the
  gutter each side; when that leaves under 720, the preview is left out
  and it is the list alone. Between 720 and 960 the preview is what
  narrows, to 320 at 720, and never under that: where there is less the
  list gives way. The width is the picker's own, whatever hangs it: a
  sheet drawn as the picker inside a dialog's scrim (the MCP servers) is
  960 with the same two columns, not the dialog's 440. Such a sheet's
  second column is acted on, not read, so under 720 it is not left out:
  it goes under the list, each the sheet's width.
- **Whether it has a preview** is a fact of its source, declared where the
  picker is opened (`PickerProps.preview`: `"none"`, `"rows"` or the
  source's own `aside`), never read from what the sheet holds: not from
  the rows, a listing or a preview that comes. A source with a preview
  has its column from the first frame, empty until there is something to
  show and on a row that has nothing; one without never has it, and a row
  of such a source that carries a preview is not drawn with one. So the
  inner split is the one the sheet opened with, as its width is
  (statiolake/project-items#320). With a preview: the tab picker (its
  rows), the agent picker and `/resume` (the session the person is on),
  the Editor's pickers (the file in the Editor), a quick pick whose asker
  declares `sessionPreview` (`pane … --choose`). Every other picker is the
  list alone.
- **Height.** The list alone is as tall as its rows, at most 10 (two-line
  rows: 8), then it scrolls. With a preview the body is 400 tall whatever
  the list holds, so the preview does not jump as the list narrows.
- **Input**: `--row-height-double`, padded by the gutter (16) at each
  end; a glyph in `--tertiary` in the 16 column, `--space-2` to the query
  at `--text-title` (so the query starts on the rows' label line), the
  count of matches in `--tertiary`. It has no edge of its own: the float is the
  field. It spans both columns.
- **List**: under a soft divider, padded by the inset (8) on every side,
  the one row (its own padding 8, so its glyph starts on the gutter), rows
  2 apart. Group headings at `--text-caption` semibold, their text on the
  gutter. The current row is
  `--selection-focused`.
- **Preview**: what the current row is, drawn by the row's kind, still
  (it takes no keys and no pointer): a file is its buffer at the match; an
  Agent is its conversation at its end; a tab or a pane is its page; a
  Workspace is its tabs; an Issue is its state,
  title and body. It is on the float's ground, padded by the gutter
  (16) on every side, and is the page's own drawing at its own type sizes, cut by the
  preview's box, never scaled. A kind with nothing to show has no
  preview: when no row of the source has one, the picker is the list
  alone; when only the current row has none, the preview's column is
  empty, not collapsed.
- **A question** is said above the input, `--space-3` above it and on
  the gutter: `--text-body` semibold. Nothing under it says how a script
  would answer (Content). A
  second question is the same picker again; Escape goes back one.
- **Foot** (optional): what the keys do here, `--text-caption`, under a soft
  divider; padded `--space-2` by the gutter (36 tall with its keycaps),
  hints `--space-3` apart, the first keycap on the gutter.
- **Keys** are one table everywhere: Down and Up (Ctrl-N, Ctrl-P) move and
  wrap, Page Down and Page Up move a page, Return chooses, Command-Return
  and Command-Shift-Return choose the other ways the entry names, Escape
  cancels or goes back, and the resume key reopens the last picker as it
  was closed.
- **Motion** (section 11): it arrives as a float (`--motion-base`,
  `--ease-enter`, from `--motion-scale-popover`) and leaves over
  `--motion-exit`. The rows re-rank in the frame of the keystroke, with
  no motion. The preview changes with the current row by a cross-fade
  (`--motion-fast`), and not at all while keys are arriving faster than
  that.
- **The command line is this picker**, and it is two things at once, each
  the component the rest of the app has: the picker over the command lines
  run before, and a line with completion. `:` and the prefix's `:` are one
  key for one thing.
  - **The field** is the picker's input, with the prompt `:` in place of
    the glyph and the line in the code role. There is no second box, and
    no border inside the float.
  - **The list is the history**: the command lines run before, newest
    first, each once, kept across restarts, filtered fuzzily by what is
    typed. One-line rows in the code role. Nothing is selected when it
    opens, so Return runs exactly what is typed.
  - **Completion** is the one completion menu (below), open at the caret
    over the list while the person types. Commands are matched fuzzily by
    their Japanese name, their English name and their id; after a command
    and a space, the candidates are that argument's. Nothing in it is
    selected until a key selects. Choosing a candidate puts it in the line
    and runs nothing.
  - **No preview side.** What a command is (its name, its English name,
    its usage, what it does, its keys) is the completion menu's details
    panel, a float beside the menu as an editor's completion docs are,
    for the candidate selected. The line never widens for it: it is the
    list alone, every picker's one width (`--picker-width`), whatever is
    typed or selected.
  - **Keys.** Down, Up, Ctrl-N and Ctrl-P go to the completion menu while
    it is open, and Tab or Return puts the selected candidate in the line.
    Ctrl-E closes the menu; then the same keys select rows of the history,
    Return on a selected row runs that line, and Tab puts it in the field
    to be edited. With nothing selected, in the menu or in the history,
    Return runs what is typed. Typing opens the menu again. Escape leaves
    and runs nothing.
- **What is not a picker.** A question with buttons (closing with work
  unsaved, removing a worktree, trusting a folder, reviewing text before
  it is sent, a rename) is a dialog. A reference that is read and closed
  (the chords) is the keys float. The notice history is the bell's float
  (Notice and notice history): its entries have buttons, so it is not a
  list of rows. A select's menu is the menu under its
  control.

What each of the app's sheets becomes:

| Today                                                                                   | Becomes                                    | Preview                                                           |
| --------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| The Editor's files, buffers, grep, symbols (`editor/page/picker/`)                      | Picker source                              | The file's buffer at the match or the symbol                      |
| `QuickPick` (a page's or an extension's quick pick, the palette)                        | Picker source                              | By each row's kind; a command has none, so usually the list alone |
| `AgentPicker` (`FolderAgentPicker`, `AgentProfilePicker`: the folder, then the profile) | Picker source, two steps                   | A Workspace that is open: its tabs. A folder or a profile: none   |
| `TabPicker`                                                                             | Picker source                              | The tab's page (its panes)                                        |
| `RecentlyClosed`                                                                        | Picker source                              | The page as it was, where DevHub still holds it; otherwise none   |
| `ThemePicker`                                                                           | Picker source                              | None: the window itself takes the theme under the current row     |
| `AgentActions`                                                                          | Picker source                              | The text the action sends                                         |
| `IssueAssignmentPicker`                                                                 | Picker source                              | The Issue: its state, title and body                              |
| A select's menu in Settings (`settings/controls.tsx`, the picker's `anchor` form)       | Float: the menu under its control          | None                                                              |
| `AgentRename`                                                                           | Dialog with one field                      |                                                                   |
| `CloseConfirmation`, `WorktreeClose`, `VoiceConsent`, the socket change in Settings     | Dialog                                     |                                                                   |
| `TrustReview`                                                                           | Dialog (its checkbox rows and two buttons) |                                                                   |
| `InjectionReview`                                                                       | Dialog (a multi-line field)                |                                                                   |
| `ChordHelp`                                                                             | Float: the keys float                      |                                                                   |
| `NotificationHistory`                                                                   | Float: the notice history under the bell   |                                                                   |

### Completion menu and its details

One rule for every source (an LSP item, a command, a setting, a value), in
the Editor and on the command line alike.

- **The menu**: a float (`--elevation-float`, `--radius-medium`, padded
  `--space-1` on every side) of the one row at `--row-height`,
  `--radius-small`, so no row touches the menu's edge. One width,
  `--float-width` (440), whatever the rows say (narrower only where there
  is no room), in the Editor and on the command line alike: no menu sized
  to its content, none widened for one place.
- **The kind**: a 16 square (`--radius-small`, the kind's colour as its
  wash) clear of the row's edges, holding a 12 glyph in the kind's own colour (the colour the buffer
  gives what the kind names: `monacoTheme.ts` `KIND_SCOPES`), in the 16
  column.
- **The label** in the code role: what accepting it inserts, matched
  characters emphasised.
- **A short detail** (a command's title, a value, a type) at the row's end,
  `--text-small`, UI role, `--secondary`, in the width the label leaves,
  cut with an ellipsis where it does not fit. The label comes first: it
  reads whole, and is cut only when it alone is wider than the row; no
  share of the row is reserved for the detail. A detail every row would
  say alike is not a column.
- The **selected row** is `--selection-focused`; its kind keeps its colour
  (`editor.css` restates Monaco's kind rules for that row and
  `designLanguage.test.ts` holds the two lists equal).

What a source puts in the row's right column and in the panel is the
declaration's, never a second text:

- **a command**: the label is its name, as inserted
  (`show_page:statiolake/review-relay`); what it does (its title:
  「レビュー」, 「Review: Open Current File」) at the right; matched on its
  name, its title, its English title and where it belongs. In the panel its
  usage as code (`commandLine.ts` `helpUsage`), then what it does, where it
  belongs and its keys (`helpMarkdown`). Every built-in command declares
  what it does (`registry.test.ts` holds none untitled);
- **a setting**: its value in effect at the right; in the panel its key as
  code, its description, then its type, default and the value in effect with
  where it comes from (`settingCommands.ts` `settingMarkdown`);
- **an LSP item**: the server's `detail` as the code line, its
  documentation under it.

The row's right column and the panel's code line are two fields
(`CompletionItem.labelDescription` and `detail`).

**The details panel** is a second float `--space-1` beside the menu (to the
left or below only where there is no room): the signature in the code role
at `--text-small`; a soft divider; the description as the hover's Markdown.
Each part padded `--space-2` by `--space-3`. 240 to `--float-width` (440) wide, as tall as its
text, never shorter than the menu; no line is cut until the panel reaches
the room there is, then it scrolls (`monaco/load.ts` `fitDetails`).

### Hover and tooltip

- **A tooltip**: the float at `--radius-small`, `--text-caption`, padded
  `--space-1` by `--space-2`, at most 480 wide. A name with facts under it
  is its first line at `--text-small` semibold; each fact's mark stands in a
  column ahead of its text.
- **The Editor's hover** and signature help: the float at `--radius-medium`,
  sections parted by soft dividers, prose at `--text-body` on a 20 leading,
  code in the code role at `--text-small` coloured by the Editor's
  tokenizers. As wide as its content up to 500 × 250, then it scrolls.

### Notice and notice history

- **A notice**: a float (`--raised`, `--radius-large`, `--elevation-float`),
  360 wide, padded `--space-3`, at the body's **top-right** corner a gutter
  from its edges, the next `--space-2` under it. The foot of a pane is where
  the person types (a prompt, a composer); a notice does not sit on it.
- Its parts: the **mark** (the severity's icon in its colour on its wash, a
  20 square, `--radius-small`); the **summary** (`--text-body` medium) on
  the mark's line; the close (small icon button); the **detail**
  (`--text-small`, `--secondary`) under the summary; then **actions** on a
  row of their own ending at the right, the notice's own answer last. They
  are default buttons: a notice never has the keys, so it has no primary.
- **Severity is the mark only.** No tinted border, no tinted ground.
- **Levels**: the app's two (`NOTICE_LEVELS`, `main/shell/noticeBoard.ts`).
  An **error** is something that failed. An **info** is what a command has
  to say that is not already on screen (an answer the person asked for, a
  result elsewhere, something under way). There is no message line: a
  confirmation of what the person just did and can see is not said at all.
  An info with nothing but its summary is the same float in one line: as
  narrow as its text (at most 360), padded `--space-2` by `--space-3`, the
  info icon with no wash box, the summary at regular weight.
- **A notice arrives softly and leaves by itself.** It arrives as every
  float does (section 11), with no sound and no stronger motion for an
  error. It leaves after the notice time the person set, an error too:
  nothing waits to be closed. The close and Escape put it away sooner.
- **A notice bound to a condition** is the other kind: its lifetime is a
  condition, not a time. It is there exactly while the condition holds
  and only then, derived from the facts (`NoticeBoard.conditions`: each
  source says its whole set, keyed by condition, whenever its facts move;
  nothing raises or withdraws one by hand), and out of sight while what it
  is about is on screen. It has no clock, and it is not in the notice
  history: it is never missed, and a condition that comes and goes would
  fill the history. The close and Escape put it away for as long as the
  condition holds; when it holds again it is a new notice, on screen. Its
  own button is how the person ends it, where one can. It arrives and
  leaves as every notice does. Progress is the simple case (a Dev
  Container build under way, a Tailscale sign-in waiting on the person); so
  is a Workspace's browser an Agent operates:
  「<Workspace> のブラウザをエージェントが操作しています。」 with 「開く」
  and 「引き継ぐ」 (to the page, and the page taken over), out of sight
  while the page is on screen, back when the person leaves it while the
  Agent still operates it, gone at the turn's end or the take-over.
- **Notice history** is where a missed notice is seen again and acted on,
  no more and no less. It is the bell's popover: a float under the bell
  (no arrow), a heading row with "clear all" as a quiet button, then every
  notice raised, newest first, each **with the same content and the same
  actions as the notice had**: its mark, its summary, its detail, its
  buttons (pressable for as long as the fact holds), and the time where
  the close was. An info is in it as an error is. An unseen notice's
  summary is medium; opening the history makes them seen. The bell counts
  the unseen ones.

### Page notice

What is wrong with one page, or stands about it (`shell/pageNotices/`,
`docs/page-notices.md`): a notice (above) like any other, naming its page.
Nothing is drawn in the page's pane — no band, strip or banner of the
page's own, and no float over it.

- **The notice, as every notice is**: its summary starts with the page's
  name; its first button is 「そのページを表示」, then the page's own, its
  own answer last. On screen once as it is first said, then in the
  notification history for as long as the page declares it; the same key
  updates in place. A notice its page withdrew (its page made again, an
  Agent of a pool shown again) and declares again as it was returns to the
  history, not to the screen.
- **Levels** are the app's two (`NOTICE_LEVELS`). Severity is the mark only.
- **Close**: where the page lets the person put it away, putting the toast
  away (×, Escape) or clearing the history is the page's close.
- **In a window of its own** (Settings, the Task Manager, the Token
  Manager) and on the phone, the page's notices are that document's own
  stack at its top right (the phone's under its bar): the toast's parts on
  the float's ground (`--raised`, `--elevation-float`, `--radius-large`,
  360 wide), no clock, the close where there is one.

### Dialog and questions

- **A dialog**: a question that must be answered. A float at
  `--elevation-modal` over `--scrim`, `--float-width` (440) wide, padded `--space-5`. The
  title at `--text-title` semibold; the body in `--secondary`: the one
  consequence, nothing else (Content, below); its answers in the order
  below.
- A question with a list is **the picker**, not a dialog with a list in it.
- At most two answers and a cancel; more is a list.
- A question in a conversation is a card in the flow.

#### The order of answers

One order, wherever DevHub asks: a dialog, the answers of a popover or of
the details composer, a permission card, a notice's actions, an empty
state's buttons, a sheet of Settings. It is the Mac's, which DevHub's look
follows.

- **In a row the answers end at the trailing edge.** The answer that goes
  on (the **default**) is last, rightmost; **Cancel** is directly before
  it; a second way on (an **alternative**) is before Cancel; an answer that
  **destroys** leads them all, apart from where Return lands.
- **A destructive answer is never the default** and is the error's fill.
  Where the only way on destroys, there is no default answer: Cancel is
  last, is the primary, and is what Return takes.
- **Return answers the default; Escape cancels.** The one primary fill is
  on what Return takes (Controls, below).
- **A row never leaves its surface.** When the answers do not fit side by
  side they stand in a column at the surface's width: the default on top,
  then the alternative, then the destructive one, Cancel last. A label is
  cut with an ellipsis only there, and only when it is still wider than
  the surface. An answer is a verb of a few words, so this is rare: a name
  (a Workspace's, a file's) belongs in the title or the body, never in a
  button.
- **A list of choices is not a row of answers.** What an Agent offers to
  pick from (a permission card's numbered choices, a question's options) is
  a list in the Agent's own order, chosen by its digit; only a surface's
  own way on and way back (the written answer's 戻る and send) are answers.
  An escalation's options are answers: the recommended one is the default,
  the others alternatives in their own order.
- **A recommendation is said by being the default, never by a tag.** Where
  a question recommends an answer (an escalation's 推奨), that answer is
  the default: last, with the one primary fill. No 推奨 label is drawn on a
  button; why it is recommended is in the question's body, and in the
  button's tooltip and accessible description. A surface whose buttons
  are never filled (a notice, an empty state) recommends nothing: its
  default is only where its own answer stands.
- **What an extension contributes is not an answer.** An extension's
  entries on a surface that asks (a task's `command.task`, review-relay's
  差分を開く) are handed as `contribution`: in the one row they stand at
  the leading edge and the answers at the trailing edge, with the space
  between (`--space-2` gaps within each); in a column they come last.
- **The primitive orders them, not the caller.** A surface names each
  answer by its role (default, alternative, destructive; Cancel is the
  surface's own) and the row lays them out (`Answers.tsx`): `Dialog`, the
  request card's written answer, the details composer's quick replies, a
  request to the Orchestrator, a notice, an empty state, the browser's
  question and Settings' trust form all draw their buttons with it
  (`answersEverywhere.test.tsx`).

### Controls

- **Button**: `--control-height`, padded `--space-3`, `--radius-medium`,
  `--text-body`. **A button reads as part of its surface until it
  matters.** Kinds: **default** (a tonal fill, `--fill`, regular weight, no
  visible border), **primary** (the accent's fill, medium weight),
  **quiet** (no fill until the pointer is on it; in a bar, a composer, a
  heading row), **destructive** (the error's fill). Hover and pressed
  change the fill's strength only (`--fill-hover`, `--fill-pressed`).
  Disabled is a weaker fill (`--wash`) and `--tertiary`.
  - **One primary where the keys are, and nowhere else.** The accent's
    fill is for the answer Return gives: in a dialog, in a question that
    waits in a conversation, in a pane's state that takes the keys (its
    one primary). A notice's action, a settings row's button and a
    toolbar's button are default. A send
    button is primary only while there is something to send.
  - Every button reserves a 1px border, transparent (`--level-edge`, so
    Increase Contrast draws it), which focus turns to the accent: nothing
    shifts. On the primary and the destructive button the same 2px edge
    is drawn, exactly as thick and where it is on every other control, and
    a 1px gap of the ground's colour is cut inside it, which only makes it
    visible on a coloured fill. The gap reads `--ground`, a variable each
    surface sets for what stands on it (the chrome, a card, a float, a
    sunken area); a button never names a surface. At 24px high the edge
    and the gap take 3px a side and 18px of the fill is left; the label
    is untouched.
  - Why this form: an outlined button (a white ground with a `--line-strong`
    edge and a medium label) was the strongest line and the heaviest label
    on a surface that draws no lines, and several accent fills competed in
    one window. The tonal fill is a tint (1.22:1 on a card and 1.21:1 on
    the chrome in DevHub Light; 1.20:1 and 1.16:1 in DevHub Dark): a button
    is identified by its label (11.9:1 and 8.3:1 on the fill) and its
    place, not by a boundary.
  - Buttons in a row are `--space-2` apart.
- **Icon button**: two sizes, decided by where it stands. In a bar:
  `--control-height` (24), glyph 16, `--radius-medium`. In a row or a tab:
  `--control-height-small` (20), glyph 12, `--radius-small`. No fill at
  rest; glyph `--secondary`.
- **Field**: `--control-height`, padded `--space-2`, `--radius-medium`,
  **a well with a quiet edge**: `--field` (the ink at 5% over whatever the
  field stands on, so the same step on a card, the chrome and a float)
  with a `--line` hairline. The edge is what says "type here" when the
  field is empty and what tells it from a button, which never has one.
  Hover: `--field-hover` and a `--line-strong` edge. With the caret, the
  edge is the focus mark. In error: the error's edge and a note under it.
  Disabled: `--field-disabled`, a `--line-soft` edge, `--tertiary` ink. The
  composer is the same form at `--radius-large`. A select or a combobox is a field with
  a 12 chevron at its end, by the same reasoning.
- **Chip, segmented control**: the button's rule. A chip is the button a
  size down (20, `--radius-small`, `--text-small`). A segmented control is
  quiet buttons side by side with the chosen one filled, as a tab in the
  strip.
- **Switch**: 32 by 20, thumb 16, no border; its track is a fill, and the
  accent when on.
- **Badge**: a pill 16 tall, `--text-caption` semibold, on `--wash-strong`;
  one that asks is on the accent.
- **Keycap**: 20 tall, `--radius-small`, on `--wash`, `--text-caption`.
- **Where a key is told.** A control's face carries its name and nothing
  else: no keycap, no `kbd`, no "(d)" inside or beside a button, an icon
  button, a tab or a chip. A key is told in exactly these places: the
  control's tooltip (the name, then the key in brackets, from the one fact
  that binds it — the bindings in effect, so a key the person rebinds is
  the key it names — never a literal of its own); a menu row's trailing key
  column; the foot hints of a picker, the command line and a composer; the
  chord help; Settings' keyboard page; and a prompt that only the keys
  answer (the Editor's question), where the key is the answer and not a
  button's ornament. The keycap is for those. Wherever it is told, a key
  is written one way: the Mac's symbols on a Mac (`⌘Q b`, `⌃D`, `⎋`), the
  names printed on the keys elsewhere (`Super+Q b`, `Ctrl+D`, `Esc`). The
  keys themselves work wherever the control is shown.
- **Menu**: a context menu is the system's own. A menu DevHub draws is the
  float (`--radius-medium`, padded `--space-1`) with the one row, keys at
  the row's end, groups parted by a soft divider.
- **Empty state**: one shape wherever there is nothing. A 24 glyph in
  `--tertiary`, a title at `--text-body` medium, one sentence at
  `--text-small` in `--secondary` (at most 320 wide), at most one button;
  centred in the room it has. In a list too small for that, the sentence
  alone on the label line.
- **A state that cannot show what was asked** (a Workspace that cannot be
  opened, a terminal that stopped, a page that failed) is the same shape
  with at most two buttons: one primary, the way on, which takes the keys,
  and one quiet answer beside it (`SurfaceAnswers`,
  `shell/components/shell/SurfaceState.tsx`). Anything more is reached
  where it lives: closing a Workspace that cannot be opened is its
  Sidebar row's close, not a third button.

### Terminal pane

The grid starts at the inset from every edge; what is left over after whole
cells goes to the right and the foot. Its ground is the surface. No header,
no scrollbar track (an overlay thumb while scrolling). A terminal that
ended is the empty state on its pane.

- **Status items**, from the left: its mode (ノーマル while the keys go to
  the program; in scrollback mode スクロールバック, and with a selection
  begun スクロールバック · ビジュアル by characters or スクロールバック ·
  ビジュアル 行 by lines); then its title as its tab says it (the terminal
  glyph, the shell and the folder, and on a remote Workspace the host).
  Nothing from the right.
- **Broadcast**: while a tab broadcasts, what is typed in one of its
  terminals goes to every terminal of the tab. The focused terminal's
  items then end with the broadcast item (the broadcast glyph in the
  warning tone and ブロードキャスト), and pressing it turns broadcasting
  off. It is at the end of the left, not among the right's switches: it is
  a state, there only while it holds, and pressing it ends the state. Each other terminal that receives has the warning's colour on its
  card's edge (1px, where the focus edge is drawn) and the broadcast glyph
  in the warning's colour as a mark at its handle's place (the terminal
  with the keys carries the mark too; opened, it is a button, on, that
  turns the tab's broadcast off); the tab has the
  broadcast glyph among its marks. It is said three times because typing
  into several terminals at once must not go unseen.

### Editor window

- **Path line**: the window's first line, `--row-height`, `--text-small`,
  `--secondary`, the file's name in `--primary`, 12 chevrons between; starts
  at the gutter; no line under it.
- **Gutter**: line numbers in the code role, `--tertiary`, right-aligned,
  ending `--space-4` before the text; the current line's in `--primary`. A
  severity's sign stands in the 16 before the number.
- **Current line**: the wash across the pane.
- **Inline diagnostic**: the worst severity's icon (12) and the message's
  first line in the severity's colour on its wash, `--radius-small`, UI role
  at `--text-small`, `--space-8` clear of the code, then `+N` for the others
  on the line. One row; it never wraps with the line (`markers.ts`
  `InlineDiagnostics`).
- **Squiggles** are Monaco's in the same roles: wavy for an error and a
  warning, three dots under the start for a hint; `Unnecessary` fades its
  range, `Deprecated` is struck through.
- **Status items**: from the left the mode (`--primary` medium) and the
  branch; from the right the problems (when there are any), the position,
  the language, and the language servers: one item a server (its name and
  state icon), or one `言語サーバー N` item for more than two without a
  command of their own. The window has no status line of its own; without
  the keys it says so by its hollow caret alone.

### Agent conversation

- **Column**: at most `--measure`, centred, the gutter either side.
  `--space-3` between parts of a turn, `--space-6` before the person's next
  message.
- **The person's message**: a well (`--sunken`, `--radius-large`, padded
  `--space-2` by `--space-3`). The only boxed text in the conversation.
- **The Agent's prose**: `--text-body` on a 20 leading, on the surface, no
  box. Code in prose: code role at `--text-small` on the wash.
- **Tool row**: the one row: a 12 twisty, the tool's glyph, its name, its
  argument in the code role in `--secondary`, its state at the end (the
  spinner, a check, the error's icon). Rows of a turn stack with nothing
  between and hang `--space-2` into the gutter so their ink stays on the
  column's line. **Output** opens under its row in a well
  (`--radius-medium`, code role at `--text-small`).
- **Working**: the spinner and one phrase at `--text-small`.
- **A question or a permission**: a card in the flow (`--line` ring,
  `--radius-large`, padded `--space-3`): the question medium, its
  consequence in `--secondary`, buttons ending at the right.
- **Composer**: a field the size of a panel (the field's well and `--line`
  edge, `--radius-large`, padded `--space-3`; the focus edge with the
  caret).
  Under the text a bar of quiet buttons and, at its end, send: the icon
  button on the accent.
- No dashed borders, no left rules, no tinted bands.
- **Status items**: its switches, as toggles from the right (hide the
  leaders' reports; direct talk, on an Agent the Orchestrator runs), quiet
  at rest. Nothing from the left. Nothing lies over the conversation's
  text, and nothing is a band across it.

### Browser page, and tabs inside a page

Web tabs live inside the browser page, as buffers live inside the Editor:
the window's strip holds DevHub's tabs only.
A browser registers no status items: its load state, zoom and container
are said in its own toolbar and tab groups, beside the address they are
about.

- **Tabs inside a page** are the lesser level of tab, drawn one way for
  any page that has them. A row `--row-height` high at the card's top: the
  page's inset above and beside, then tabs `--control-height-small` (20)
  high, 2 apart; `--radius-small`, `--text-small`, a 12 icon. The current
  one is on `--wash` with `--primary` ink, not the selection's fill, so the
  strip's tab stays the stronger mark.
- **Width**: every tab the same, an equal share of the row, at most 160
  and at least 64; a title cuts at its end; the close takes room only on
  the current tab and under the pointer. Under 64 the tabs furthest from
  the current one leave into a count after the "+", which opens the picker.
- **The row's end** keeps its last 188px clear: the pane's handle is on the
  same line (same top, same height, 174 at its widest), never over a tab.
- **Whose session a web tab is in.** A Workspace has one browser; each web tab
  is in a container: the person's kept session, one of the person's
  private containers, or one of an Agent's. Each container but the kept
  session is a **tab group**: a chip (20 high, `--radius-small`, padded 6)
  with a 12 glyph for whose it is (the crossed eye for the person's, the
  Agent's glyph for an Agent's) and the container's name ("Private 1",
  "admin"; never a raw id) on the group's colour with `--surface` ink,
  then the group's tabs. The chip and the line are one shape: the chip's
  bottom corners are square and a 2px line of the group's colour runs from
  the chip's left edge, at the chip's bottom, under every tab of the group
  (a folded group is the chip on its line). The chip pressed
  folds the group to the chip alone; when the row runs out groups
  fold by themselves (furthest from the current first, never the current
  one) before any tab leaves into the count. The colours are `--group-1`
  to `--group-6`, used here only; a container takes the lowest colour no
  open container of this browser has and keeps it, and beyond six they
  repeat. Colour never stands alone: the name and the glyph are always
  there. The toolbar's last slot names the current tab's container in
  full.
- **The toolbar**: `--strip-height` on the card's ground, padded by the
  inset; icon buttons (24) 4 apart; the address as the one field (the
  field primitive) filling the room, 8 from its neighbours; then whose
  session the current tab is in (for the kept session, what an Agent may
  do there, as a quiet button; otherwise the heading's glyph and name in
  full), and the rest in a menu. A `--line` hairline under it in both
  themes (foreign content).
- **The web content** is clipped to the card's lower corners. It is a
  native view, so the rounding is the view's own border radius (**to
  verify** on the Electron version in use); where that is not available
  the card keeps an 8px foot of its own ground under the view.
- What DevHub draws over the page keeps the `--over-page-*` set.
- **A page an Agent operates** (`docs/browser.md`, "Operated pages") takes
  none of the person's pointer: its slot lies over it with the default
  cursor, and draws nothing until the pointer is there. Then, at the
  page's foot a `--space-3` from its edges, one float (the browser's note
  on `--surface`, `--radius-large`, `--elevation-float`) says who has it
  with 引き継ぐ, the accent's action; it fades in and out over
  `--motion-fast` on `--ease-standard`. The toolbar keeps its accent and
  its own 引き継ぐ.

### Settings

A window of its own, structured as the app has it: a toolbar on `--chrome`
with the sections as a centred row of tabs (a glyph over a caption, the
current one on `--selection` with its glyph in the accent), and under it
the section's page on `--surface`. The page is one column of at most
`--measure`: groups under `--text-caption` semibold headings `--space-6`
apart; the tab names the section, so the page has no heading. A setting is
a line: its name, a sentence under it at `--text-small` where it adds
something, its control at the line's end; lines parted by soft dividers.
No box around a group. A value the file has wrong is the field in error; a
problem with the whole file is a strip on its severity's wash.

### Status, flag, place chip, item link

- **Status** is one vocabulary for every state DevHub shows (a Sidebar
  row, a tab, a task in the plan, an Agent named as a value, a tool row,
  a count): a 12 mark in a 16 box with **a shape of its own** and a colour,
  and its word beside it where there is room. No state is told by colour
  alone. Working: the spinner, `--status-working`. Asks the person: a
  filled disc, `--status-waiting`. Idle: a ring, `--status-idle`. Done: a
  check, `--status-done`. Failed: a cross, `--status-error`. Held: two
  bars, `--tertiary`. Not read yet: a dashed ring, `--tertiary`.
  Neglected: a triangle, `--status-error`. Gate: a diamond, `--secondary`.
  Unread: a small disc, the accent. Direct talk (直接会話中: the person
  talks with a member past the Orchestrator, which holds its
  instructions): a speech bubble, the accent, its word in the accent too
  — a state the person is in must be seen wherever they look, the board,
  the Sidebar's row and under the composer they type in
  (statiolake/project-items#323). The word is `--text-small` in
  `--secondary`, and in the state's colour for asking, direct talk, failed
  and neglected where the ground is the page's (a card, a float). The status
  bar is the stated exception: there the word stays in the two inks and
  the tone is the icon's alone, because a status colour as text falls
  under 4.5:1 on the chrome's wash.
  The Sidebar and the tab strip show the mark alone; the word is in the
  tooltip.
- **A flag** is a fact beside a state, never a state: a pill 16
  high, padded 6, `--text-caption`, quiet on `--wash`. Today one fact uses
  it: queued (キュー待ち) on a node of the Orchestrator's plan. A fact that is
  a warning or a danger would stand on the severity's wash in its colour.
- **A count** is a status item with a number: a state's mark, its word
  and its number (`--primary` semibold, tabular). It is drawn only in the
  status bar, and has no ground of its own.
- **A place chip** names a place inside DevHub by its current name and is
  pressed to go there: an Agent (its status mark and display name), a
  Workspace, a file (`name:line`), a task or an escalation (its number
  and title). Before the name, the kind's glyph, 12, in `--secondary` (the
  Sidebar's glyph for that kind); the name in `--primary` at
  `--text-small`; 20 high, padded `--space-2`, `--radius-pill`, on `--fill`
  (the button's hover and pressed). Small, inside a card's line: 14 high,
  `--text-caption`, `--secondary`. A chip's **facts** stand after its name
  in `--secondary`, a `·` between them and before a state's words after
  them (an Agent's model and effort, in its conversation's pickers' words:
  `Opus 4.5 · high`). A fact is shown whole or not at all: when the chip
  is narrow the last fact goes, with its `·`, then the one before it, and
  only then is the name cut; the tooltip says them all. The small chip
  says its facts in the tooltip alone. A place that has closed is the same
  chip in `--tertiary` with no fill and goes nowhere. It is **one
  primitive**: the chip a conversation draws for a `devhub:` link, the
  Workspace and the Agent in the plan's details, and a node's main Agent
  are this chip and nothing else.
- **An item link** names an Issue or a pull request in a line of other
  things: its state's glyph (14) in the state's colour (open
  `--status-idle`; merged or closed as done `--status-done`; a closed pull
  request `--severity-error`; a draft or not planned `--tertiary`), its
  number in `--secondary`, its title cut at its end; 20 high,
  `--radius-small`, no ground until the wash under the pointer. After the
  title it may say, quietly (`--text-caption`, `--secondary`, never cut),
  the facts a person asks of that kind of item: an Issue its Project lane
  (a badge) and its assignees, a pull request where it is to merge
  (`→ develop`; `→ owner/repo:develop` when it comes from another
  repository's fork). The tooltip says the same in words. **A link's
  underline marks its label alone**: the title, or the reference as
  written while no title is known. The glyph, the number beside a title
  and the facts after it ride in the same press target and tooltip and are
  never underlined, at rest, under the pointer or with the keys. It is the
  app's item row (`ItemRow.tsx`) set in a line, and the only form an Issue
  or a pull request reference takes outside a list of them. It is the
  place chip's sibling, **a second primitive and not the same one**: a
  place chip is a place in DevHub, live, that takes the person there; an
  item link is a thing on GitHub, opened in a browser, whose state is
  GitHub's and whose title is read as words. So it has no fill (it reads
  as a link in a line) and its glyph is the state. They share the height
  and the line they sit on.
- There is no label and value list: what a surface says about a thing is
  said by place chips, item links and words.

### Orchestrator plan

**The plan stays the graph the app has; it is restyled, not
restructured.** Dependencies are a graph and not a tree, and the graph is
what shows at a glance what is worked on now, what waits behind it and
what each task waits on. The layout (`planGraph.ts`: the first column is
what can be worked on now, each other node in the column of its longest
path, 260 by 60, 14 between rows, 48 between columns), a node's three lines
and the edges are the app's. Only the look changes, and
what is not shown (the last two items):

- **The page has no bar.** The graph starts at the card's inset and
  scrolls both ways under the handle alone. A new request is an action,
  not a state: it is a command in the palette, with its key on its row.
- **Status items**, from the left: the count that calls the person
  (回答待ち, with the asking mark; at none, no tone), the members and the
  leaders (running against the limit; how many are queued is the tooltip).
  A count pressed goes to the next node in that state. The counts of
  waiting, unread, gates and abandoned tasks are not shown. From the
  right: the run mode, one item of three choices (Full, Saving, Off)
  side by side, the one in force filled, one press to change it (the
  status bar's choices); and GitHub
  (its disc and the word), which opens its card.
- **A node is a card**, not a row: it stands alone on the pane's ground,
  holds three lines and is not one of a list's rows. `--raised`, a
  hairline `--line` edge, `--radius-large`, padded 6 by 8. Its three lines
  are the app's: the number, other Agents' marks, the state and its flag;
  the title; the main Agent (or a gate's owner, or its check line: when it
  was last checked and when it will be next, for a gate DevHub cannot
  check itself). The state is the status primitive (its mark and its
  word); the one flag is queued; an Agent is its status mark and name at
  `--text-caption`. A card has one spinner: while its state turns (処理中,
  a member at work), an Agent at work is that same fact and stands by its
  glyph.
- **A node's edge says one thing**: a task that asks the person has an
  accent hairline and a 3px `--selection-focused` ring; an unread one a
  dashed `--line-strong` edge; a gate has no fill, only the hairline and
  its diamond; under the pointer or with the keys, the focus edge. No
  glow, no extra shadow.
- **Pinned**: a pinned task runs even while the Orchestrator is off, so
  the person must see that it exists. Its node always has a 1.5px
  `--pinned` edge, over every other edge. The pin is at the node's top
  right corner (18 square, `--radius-small`, a 12 glyph, 4 from the
  edges): in `--pinned` when the task is pinned; in `--tertiary` while the
  pointer is over the node or the pin has the keys; otherwise not drawn.
  The details' head has the same toggle. The pin is never one of the
  details' chips. `--pinned` means only this; the bond's yellow (`--bond`) is a
  different token because it means a tie between panes.
- **The ripple**: a node that asks the person ripples so that it is
  noticed. A 2px accent ring starts on the node's outline at 50% opacity
  and reaches 8px out on every side at no opacity by 70% of a 2400ms
  period, `--ease-standard`, without end; every asking node is in step
  (one phase for the page). It only scales and fades and moves nothing
  (`docs/motion.md`, "What may animate"). Under reduced motion it does not
  run; the accent edge and the ring stay.
- **The critical path is not marked.** The graph shows it by its shape;
  nothing is added.
- **Lines**: 1.25px in `--line-strong` with an arrowhead; the lines of the
  node under the pointer are 2px in the accent and the others fall to 35%.
- **Details** are a float (`--raised`, `--elevation-float`,
  `--radius-large`, the float's inset) placed as the app places it: as
  wide as the pane allows, 600 at most; beside the node, else under or
  over it, wherever it hides the least; never over its own node. They are
  the state of the history entry: Back closes them, and the graph does not
  scroll while they are open. Inside, and nothing else: the number and
  title with the pin toggle; one wrapping line with the Workspace and the
  Agent as place chips and the Issue and its pull requests as item links (what
  is absent is not there; no labels); the question when the task asks; and at the foot **the
  composer, always there, the conversation's own component** without the
  model, effort and permission pickers. Sending
  answers while the task asks the person and
  instructs the task's Agent otherwise; there is no second answer field.
- **Deadlines are not shown.** A deadline, an estimate, a latest finish and
  every flag derived from them (late, overdue, at risk, a gate overdue)
  are data the leader plans priority with; no surface draws them: not a
  node, not the details, not the counts, not the Sidebar.

### The phone's page

The same language at a finger's sizes: its bar is `--chrome` over
`--surface` with no line; its sheets are the float at
`--elevation-modal` with `--radius-large` top corners over the scrim; its
rows are the one row at `--touch-target` with `--text-touch`, pressed with
the strong wash (a touch has no hover).

**The status bar is a sheet** on the phone's page (`web/StatusSheet.tsx`):
a swipe up from the bottom edge, or the handle at the pane's foot (a grip
on `--chrome`), opens the sheet, which lists the pane's registered items —
the same items, from the same registry, as the window's bar — stacked, the
left side first, each usable at a finger's size (a set of choices as the
segmented control at `--touch-target`, a switch lit when on, a command, a
card under its row). A finger has no tooltip, so each row says its item's
under it in `--secondary`.

### An extension's page

Section 10. A status item an extension's server contributes is the one
status item, among the Editor's. With extension API 5 an extension's page
registers its own items through the same contract as DevHub's pages: it
describes them, DevHub draws them.

## 8. Composition

How the components make the window. Each is drawn at full size in the book.

- **The frame is one chrome**: the title bar, the Sidebar, the strip, the
  status bar and the ground under the panes. Pages are cards on it. Do not
  introduce a second ground for any band of the frame (a row of kinds, a
  toolbar, a banner): it is either chrome or it is in the body.
- **Sidebar + tree.** The Sidebar's selection says which Workspace; the
  strip's current tab says which layout; the focused card's edge says which pane.
  Three different marks for three different questions, never the same mark
  twice.
- **Tabs of mixed kinds** are one strip. Do not group them by kind, colour
  them by kind, or give a kind its own strip.
- **Splits, two and three deep.** Only gaps between panes: no line, no
  shadow, no header band. Do not make a pane flush with another or with the
  window's edge. A split is made as asked, however small its panes come
  out (`splitPlace`, `model/layoutTree.ts`), with one exception: a split
  to the left or right that would leave a pane under 240 wide stacks under
  the pane instead. Nothing is moved to another pane and nothing is
  refused for want of room. A split that names its
  size (an output window of so many lines), a border dragged and a pane
  resized are their asker's own measure and keep only two cells.
- **A zoomed pane** is the same card, grown to the body; its handle's
  mark and its focus edge say so. Nothing in the strip does.
- **A picker over the window** takes the keys and so takes the current
  mark: the pane's focus edge goes while it is open. Do not dim the window.
- **A notice** floats at the body's top right and moves nothing. Do not
  attach it to a pane, tint it, or stack more than three: older ones go to
  the history.
- **A narrow window.** Heights, insets and type never change. Under 880
  wide the Sidebar is hidden and its button shows it over the body as a
  float; lit controls lose their words; tabs shrink and overflow; a
  conversation's column takes the pane's width less the gutters.
- **Nesting**: a float never contains a float's chrome (a field with a
  border inside a bordered float; a card inside a card). A list inside a
  float is rows on the float's ground.

Do and don't, in one line each:

| Do                                              | Don't                                                 |
| ----------------------------------------------- | ----------------------------------------------------- |
| Part panes by the gap.                          | Draw a line between panes or under the strip.         |
| Say focus with the element's own edge.          | Ring it from outside at an offset.                    |
| Start boxes at the inset and ink at the gutter. | Pick a padding that "looks right" for one component.  |
| Take a height from the list.                    | Give a bar or a row a height of its own.              |
| Say a severity with its mark.                   | Tint a border or a ground with it as well.            |
| Put a section's actions on its heading.         | Float controls between rows.                          |
| Use the one row with a second line.             | Invent a card for an item of a list.                  |
| Let the float be the field.                     | Put a bordered field inside a bordered float.         |
| Use the accent for where the keys are.          | Use the accent for emphasis or decoration.            |
| Say a page's state with its status items.       | Give a pane a status line or a page a bar of its own. |

## 9. The guard

`shell/styles/designLanguage.test.ts` holds the language. Today it holds the
vocabulary (no literal colour, size, spacing, radius or duration in a
migrated sheet; every custom property read is declared; AA for the text
tokens). The implementation plan adds the grammar:

- **the step**: every built-in theme's chrome differs from its surface by
  at least 0.035 in OKLCH lightness;
- **lines have roles**: outside the primitives' sheet, a migrated sheet may
  use `--line-soft` freely, `--line` only where listed (a float's ring, a card, a slot),
  `--line-strong` not at all (it belongs to the control primitives), and no
  `dashed`, no border wider than 2px, no `box-shadow` other than the two
  elevations and `none`;
- **heights and insets**: `height`, `min-height` and `line-height` join the
  guarded properties (only tokens);
- **states once**: a migrated sheet has no `:hover`, `:active` or
  `:focus-visible` rule that sets `background` or `outline` (those are the
  hit target's);
- **the strip**: `tabStrip.css` has no `border` and no `box-shadow` but the
  drop mark's;
- **one status bar**: only the shell's status bar draws a status item; no
  page's sheet or component draws a status line, a counts bar or a bar at
  its pane's top.

### Migration

Every family is on the tokens and in the guard's `MIGRATED` list (the
Editor; the shell's pickers, sheets, dialogs, notices, Sidebar, title bar,
tooltips and strip; the Agent conversation and the Orchestrator; Settings;
the terminal's chrome, the Task Manager, the token manager, the pane page,
the phone's page and extension pages). The list only grows. Moving each
family from the old tokens to this language is the implementation plan's
order of work.

## 10. Extension pages

An extension draws its page with this language. DevHub injects two
stylesheets into each extension's frame, and nothing else:

- **The tokens**, as CSS variables prefixed `--dh-`. DevHub writes their
  values and rewrites them when the theme (or Increase Contrast) changes;
  the extension does nothing to follow.
- **The primitives**, as classes prefixed `dh-`, written with those tokens
  alone: `dh-page`; `dh-title`, `dh-heading`, `dh-text`, `dh-caption`,
  `dh-code`, `dh-kbd`; `dh-button` (`data-kind`: `primary`, `quiet`,
  `destructive`; `data-size="small"` for a chip), `dh-icon-button`,
  `dh-segmented`; `dh-field`; `dh-switch`; `dh-list`, `dh-list-heading`,
  `dh-row`, `dh-row-label`, `dh-row-detail`; `dh-status`, `dh-badge`;
  `dh-card`, `dh-toolbar`, `dh-divider`; `dh-message`; `dh-empty`.

CSS only: no script and no components. State comes from the platform
(`:hover`, `:focus-visible`, `:disabled`) and from ARIA attributes
(`aria-selected`, `aria-pressed`, `aria-current`, `aria-invalid`), never
from a class a script must toggle.

**It is a public, versioned contract** (version 1, shipping with extension
API 5). The reference is `docs/design/book/extension.css`; the picture is
`docs/design/book/extension.html`, a page built from it alone.

- Every `--dh-` variable and every `dh-` class in that file is public.
  Public tokens: the grounds (`surface`, `raised`, `sunken`, `wash`,
  `wash-strong`, `fill`, `fill-hover`, `fill-pressed`, `selection`,
  `selection-focused`, `ground`), the inks (`primary`, `secondary`,
  `tertiary`, `accent`, `accent-ink`), the lines (`line`, `line-soft`,
  `line-strong`, `focus-ring`, `hairline`), severities and statuses, the
  space scale and `inset`, the radii and `elevation-float`, the type sizes,
  leadings, weights, fonts and `measure`, the control, row and icon sizes,
  and the motion pair.
- Not public: the frame's own tokens (`chrome`, the bars' heights, the
  Sidebar's width, the scrim, the modal elevation, what is drawn over a
  web page). An extension's page stands on a pane's card and never draws
  the frame.
- A name is never removed or given another meaning within a version; names
  may be added; a removal is a new version, announced with the API's.
  **Values are not part of the contract**: a page uses `var(--dh-accent)`,
  never the colour it holds today.
- What DevHub has no primitive for (a chart, a canvas, a diagram) stays the
  extension's own, drawn with its own library in the tokens' colours, type
  and spacing. DevHub does not grow a component for it (CLAUDE.md;
  `docs/decisions/editor-extensions.md`, decisions 26 and 27).
- `ui.theme()` gives script the same roles (for a canvas); its values are
  derived from the same tokens, so the two never disagree.
- One source: DevHub's own surfaces are drawn with the same tokens and the
  same primitive rules. The injected sheet is generated from them, not a
  second stylesheet kept alike by hand.

An extension's page follows every rule above: one ground, space before
lines, one primary button, the one focus edge, the content rule.

## 11. Motion

**No state changes by a cut.** Everything the person sees change is shown
changing: it arrives, leaves, moves or turns from one look into the
other. The rules of how are `docs/motion.md` (only transform and opacity
move; start and end are real layout positions; one motion per cause) and,
for panes, `docs/pane-motion.md`. This section says which motion each
change in the language has.

- **Input never waits.** A key, a click or a scroll acts in the frame it
  happens: the layout, the focus, the selection and the text are final at
  once, and the motion plays over that. Nothing queues behind an
  animation, and a second input during one starts from where things are
  seen. What the person is steering by hand (a resize drag, a dragged
  ghost, a held resize key, typed text, the caret) has no motion at all.
- **The motion begins on the frame after the input; what takes time
  happens under it.** What an input changes on screen is decided from
  what DevHub already holds (the layout tree, the keymap, what is
  mounted), so the change and its motion start in the next frame. A round
  trip to a backend (a PTY made or ended, the terminals read, a page
  loaded, rows fetched) never comes before that frame: a new pane's card
  arrives in its ground and its content is drawn when it exists, a float
  mounts and its rows fill in, and what is typed meanwhile is held for
  where the keyboard will be. Where an answer must come first because it
  decides whether anything changes at all (a close asks whether a program
  would be lost), that one reading is the whole wait, and a refusal is a
  question, never a silent nothing. Tested: `test/app/pane-latency.mjs`
  (the `latency` stage) bounds a key's way to the first changed frame for
  a split, a new tab, the keyboard moved, a zoom and a close, and that a
  character typed after a split is the new pane's
  (`docs/pane-motion.md`, "The card first").
- **Only the tokens.** No new duration or curve is needed; every row below
  uses one that exists:

  | Name                       | Value                                     | For                                                             |
  | -------------------------- | ----------------------------------------- | --------------------------------------------------------------- |
  | `--motion-instant`         | 80ms, `linear`                            | A response that follows a level as it moves.                    |
  | `--motion-fast`            | 120ms, `--ease-standard`                  | A look turning into another in place: colour, edge, opacity.    |
  | `--motion-base`            | 180ms, `--ease-enter`                     | Something arriving.                                             |
  | `--motion-slow`            | 240ms, `--ease-enter` / `--ease-standard` | A larger arrival; a disclosure.                                 |
  | `--motion-slower`          | 320ms, `--ease-pop`                       | A small control popping in.                                     |
  | `--motion-exit`            | 140ms, `--ease-exit`                      | Something leaving.                                              |
  | glide (`GLIDE_MS`)         | 240ms, `--ease-standard`                  | A change of place (FLIP), `translate()` only.                   |
  | pane                       | 167ms; zoom 250; a key's step 83          | Panes, WinUI's point to point `cubic-bezier(0.55, 0.55, 0, 1)`. |
  | follow (`FOLLOW_GLIDE_MS`) | 167ms, the pane curve                     | A transcript following what arrived.                            |

  An arrival rises `--motion-rise` (6), grows from `--motion-scale-in`
  (0.985; a float from `--motion-scale-popover`, 0.96, with half a rise)
  and fades in. A leaving fades with half a rise, in place.

- **Reduced motion.** Nothing travels and nothing scales: an arrival and a
  leaving are their fade alone (the distance and scale tokens are zero);
  a glide, a pane motion and a follow do not run (the layout is simply
  there); a loop (the spinner, the ripple) stands still in its resting
  look. A look turning into another in place (colour, edge, opacity at
  `--motion-fast`) still turns, because it moves nothing. Each row says
  what it becomes.
- **What never animates**: a terminal's cells and a web page's content
  (they are not DevHub's to move), typed text and the caret, anything
  under the pointer while it is dragged, a theme change (the new colours
  land in one frame). These are stated here so that they are not taken
  for cuts to fix.

### Every change

"Has" names where the app does it today; "has, not wired" is built and
tested but not connected since DevHub took over the layout; "new" does
not exist yet. RM is what it becomes under reduced motion.

**Panes**

| Change                                         | What moves, from where to where                                                                                                                                             | Time, curve                             | RM               | Today                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Focus goes to another pane                     | The edge of the card that loses it turns from `--focus-ring` to nothing while the edge of the one that gains it turns to `--focus-ring`; both at once, in place             | `--motion-fast`, `--ease-standard`      | Stays (a colour) | Has (`shell/window/paneGlide.ts`, the edge box)                                                                                                                                                                                                                                                                    |
| A tab's broadcast turns on or off              | The edge of every other receiving terminal's card turns to `--severity-warning` (or back) in place, all at once; the mark fades in at the handle and on the tab             |
| Split                                          | The split pane's far edge travels to the new boundary; the new pane is uncovered in place                                                                                   | pane, 167                               | At once          | Has (`shell/grid/paneMotion.ts`, played by `window/paneGlide.ts`)                                                                                                                                                                                                                                                  |
| Close                                          | The neighbours grow over the closed pane's last picture                                                                                                                     | pane, 167                               | At once          | Has (`paneMotion.ts`, `paneGlide.ts`)                                                                                                                                                                                                                                                                              |
| Move, swap, rotate, equalize                   | Every edge that moved, on one clock; a pane that changes place travels from its old rectangle to its new one                                                                | pane, 167                               | At once          | Has (`paneMotion.ts`, `paneGlide.ts`; rotate is a swap of all)                                                                                                                                                                                                                                                     |
| Resize by key, one step                        | The edges that moved                                                                                                                                                        | pane, 83; a held key 0                  | At once          | Has (`paneMotion.ts`, `grid/paneScene.ts` for a held key)                                                                                                                                                                                                                                                          |
| Resize by drag                                 | Nothing: each position is drawn under the pointer                                                                                                                           | 0                                       | Same             | Has                                                                                                                                                                                                                                                                                                                |
| Zoom, unzoom                                   | The zoomed card grows from its rectangle to the body; the others slide 30% of its travel away and fade under it. Back the same way                                          | pane, 250                               | At once          | Has (`paneMotion.ts`, `paneGlide.ts`)                                                                                                                                                                                                                                                                              |
| Glance: a page arrives over a pane             | The arriving page fades in over the page beneath, rising `--motion-rise` and growing from `--motion-scale-in`, inside the card (the card does not move)                     | `--motion-base`, `--ease-enter`         | Fade only        | Has (`paneGlide.ts`, `motion.tsx` `arrive`)                                                                                                                                                                                                                                                                        |
| Glance: the page leaves                        | It fades, half a rise down, showing the page beneath, which did not move                                                                                                    | `--motion-exit`, `--ease-exit`          | Fade only        | Has (`window/ShellDocument.tsx`: the region stays for its leaving). Two exceptions, each gone at once: a browser's page (its picture is a native view) and an Editor's page (the Editor draws every window on its one surface, which stops drawing a window the moment it closes; its region still lingers, empty) |
| Glance: the page is detached beside            | A split: the card's far edge travels to the new boundary and the detached page is uncovered in the new pane, while the old card shows the page beneath from the first frame | pane, 167                               | At once          | Has as the split (`paneMotion.ts`)                                                                                                                                                                                                                                                                                 |
| Bound panes moved or resized                   | The two cards and the bond between them travel as one rectangle                                                                                                             | pane, 167                               | At once          | Has as any pane's move (`paneGlide.ts`); the bond mark follows its border                                                                                                                                                                                                                                          |
| The bond mark appears, goes                    | Fades in, fades out, in the gap                                                                                                                                             | `--motion-fast` in, `--motion-exit` out | Stays            | Has (`pane/panePage.css`, the mark's opacity)                                                                                                                                                                                                                                                                      |
| The handle opens, closes                       | Its width, its ground's opacity and its elevation, the right edge fixed (it lies over the card and moves nothing)                                                           | `--motion-fast`, `--ease-standard`      | At once          | Has (`pane/panePage.css`, the handle's width)                                                                                                                                                                                                                                                                      |
| The status bar's page changes                  | The old page's items fade out as the new page's fade in, in place; nothing travels. The new items take a press from the first frame                                         | `--motion-fast`                         | At once          | New (`motion.tsx` `Lingers` for the fade)                                                                                                                                                                                                                                                                          |
| A count in the status bar changes              | The old number fades out and the new fades in, in the same box (tabular figures; the box takes its new width at once)                                                       | `--motion-fast`                         | Stays            | Has (`motion.tsx` `Count`)                                                                                                                                                                                                                                                                                         |
| A pane is dragged                              | The ghost appears by a fade and then follows the pointer with no motion; the card left behind dims                                                                          | `--motion-fast` for the fade            | Stays            | Has: the ghost and the dim (`pane/panePage.css`, `.pane-ghost`, `.pane-dim`)                                                                                                                                                                                                                                       |
| The drop preview moves to another half or pane | The preview at the old place fades out as the one at the new place fades in                                                                                                 | `--motion-fast`                         | Stays            | Has (`pane/panePage.css`, `.pane-drop[data-leaving]`; `PaneApp.tsx` keeps the old mark for its leaving)                                                                                                                                                                                                            |
| The pane is dropped                            | It travels from the ghost's rectangle to its place; the others as in "move"                                                                                                 | pane, 167                               | At once          | Has the drop; the travel from the ghost is not wired                                                                                                                                                                                                                                                               |

**Tabs**

| Change                           | What moves                                                                                                           | Time, curve                                | RM                      | Today                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------ |
| A tab opens                      | The new tab arrives in its place (fade, from `--motion-scale-in`); the tabs after it glide from where they were      | `--motion-base`, `--ease-enter`; glide 240 | Fade; no glide          | Has (`components/tabStrip/TabStrip.tsx`, `glide.ts` with a scale arrival)                  |
| A tab closes                     | It fades in place; the tabs after it glide over its place                                                            | `--motion-exit`; glide 240                 | Fade; no glide          | Has (`TabStrip.tsx`, `motion.tsx` `useLingering`)                                          |
| The current tab changes          | The old tab's ground fades out as the new one's fades in; the body's panes are drawn at once                         | `--motion-fast`                            | Stays                   | Has (`styles/shell.css`, the ground's transition)                                          |
| A tab is reordered               | The dragged tab follows the pointer; the others glide to make room; dropped, it glides from the pointer to its place | glide 240                                  | No glide                | Has for the Sidebar's rows (`styles/reorder.css`, `glide.ts`); the tabs glide (`glide.ts`) |
| A tab group folds                | Its tabs fade; the chip stays; what is after it glides left                                                          | `--motion-exit`; glide 240                 | Fade; no glide          | Has as the tabs' glide and leaving (`TabStrip.tsx`); not seen on screen                    |
| A tab group unfolds              | What is after it glides right, then its tabs arrive                                                                  | glide 240, then `--motion-base`            | Fade; no glide          | Has as the tabs' glide and arrival (`TabStrip.tsx`); not seen on screen                    |
| A key is refused in a locked tab | The lock's ground and a nudge                                                                                        | 480ms in all (`--motion-fast` × 4)         | The ground and ink only | Has (`components/tabStrip/tabStrip.css`, `devhub-tab-lock-*`)                              |

**Floats**

| Change                                                                             | What moves                                                                                                           | Time, curve                                                  | RM        | Today                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A picker, the palette, a menu DevHub draws, a popover (the plan's details) arrives | Fades in from `--motion-scale-popover`, half a rise, from the side it hangs from                                     | `--motion-base`, `--ease-enter`                              | Fade only | Has (`styles/macos.css` `picker-popover-in`; `tokens.css` `--float-arrive`)                                                                                                                                                                                        |
| The same leaves                                                                    | Fades in place, half a rise                                                                                          | `--motion-exit`, `--ease-exit`                               | Fade only | Has for what the window's modal layer holds (`ShellDocument.tsx` `ModalSlot`; `macos.css` `.modal-slot[data-leaving]`) and for the plan's popover and a tooltip (`motion.tsx` `Lingers`). A dialog of the Settings page, which has no modal layer, is gone at once |
| The picker's preview changes with the current row                                  | The old preview fades out as the new fades in; none while keys arrive faster than the fade                           | `--motion-fast`                                              | Stays     | Has (`components/shell/Picker.tsx`, `macos.css` `.picker-preview`)                                                                                                                                                                                                 |
| A tooltip                                                                          | Fades in after its delay and out when the pointer leaves; one that follows another within 300ms appears with no fade | `--motion-fast` in, `--motion-exit` out                      | Stays     | Has (`tooltip/TooltipApp.tsx`, `tooltipPage.css` `tooltip-in`)                                                                                                                                                                                                     |
| A dialog arrives                                                                   | The scrim fades in; the panel arrives as a float                                                                     | scrim `--motion-fast`; panel `--motion-base`, `--ease-enter` | Fade only | Has (`macos.css` `.mac-dialog`, `.mac-dialog-scrim`)                                                                                                                                                                                                               |
| A dialog leaves                                                                    | The panel leaves as a float; the scrim fades with it                                                                 | `--motion-exit`                                              | Fade only | Has (`macos.css` `.modal-slot[data-leaving]`)                                                                                                                                                                                                                      |

**Notices**

| Change                                              | What moves                                                                                                                                                                                                                                | Time, curve                                              | RM            | Today                                                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------- | ---------------------------------------------------------------------- |
| A notice arrives                                    | Fades in, rising `--motion-rise`, from `--motion-scale-in`, at the stack's end                                                                                                                                                            | `--motion-base`, `--ease-enter`                          | Fade only     | Has (`styles/toast.css` `toast-in`)                                    |
| A notice leaves, by its time or by its close button | Fades with half a rise, in place. The same motion for both: how it left is not said by motion                                                                                                                                             | `--motion-exit`, `--ease-exit`                           | Fade only     | Has (`toasts/ToastStack.tsx`, `motion.tsx` `useLingering`, `useLeave`) |
| The stack closes up after one leaves                | The notices after it glide into its place, starting when it has gone                                                                                                                                                                      | glide 240                                                | No glide      | Has (`ToastStack.tsx`, `glide.ts`)                                     |
| The bell's count changes                            | The number fades to the new one; from none to one the badge pops in; to none it fades                                                                                                                                                     | `--motion-fast`; the pop `--motion-slower`, `--ease-pop` | Stays; no pop | Has (`motion.tsx` `Count`; `shell.css`, the badge's pop)               |
| An error and an info                                | The same arrival. Severity is the icon and the colour, never a different or stronger motion (no shake, no pulse). They do not differ in staying either: each leaves by its time; only a notice bound to a condition stays, while it holds |                                                          |               | Has (one arrival for every level, `toast.css`)                         |

**Rows and lists**

| Change                                   | What moves                                                                                                                    | Time, curve                                              | RM             | Today                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------- | ------------------------------------------------------------------ |
| The selection moves                      | The new row has its ground in the first frame (input never waits); the old row's ground fades out                             | `--motion-fast` for the old row                          | Stays          | Has (`styles/shell.css`, the ground's transition)                  |
| A row is added (the Sidebar)             | The row arrives; the rows after it glide down                                                                                 | `--motion-base`, `--ease-enter`; glide 240               | Fade; no glide | Has (`glide.ts`)                                                   |
| A row is removed (the Sidebar)           | It fades and collapses to nothing; the rows after it follow                                                                   | 180ms (`row-exit`)                                       | Fade; at once  | Has (`shell.css` `row-exit`)                                       |
| A node appears in the plan               | Arrives in its place                                                                                                          | `--motion-base`, `--ease-enter`                          | Fade only      | Has (`macos.css` `mac-arrive`; `motion.tsx` `LingeringList`)       |
| A node leaves the plan                   | Fades in place                                                                                                                | `--motion-exit`                                          | Fade only      | Has (`motion.tsx` `LingeringList`)                                 |
| Nodes change place when the plan changes | Each glides from where it was seen to its new place, one clock                                                                | glide 240                                                | At once        | Has (`agents/OrchestratorScreen.tsx`, `glide.ts`)                  |
| The plan's lines after such a change     | The drawing of the old lines fades out and the new one fades in over the glide (a line is in an SVG and is never transformed) | `--motion-slow`, `--ease-standard`                       | At once        | Has (`orchestrator.css` `.orchestrator-graph-lines`)               |
| A status mark changes state              | The old mark fades out and the new fades in, in the same box; to done, the check pops in                                      | `--motion-fast`; the pop `--motion-slower`, `--ease-pop` | Stays; no pop  | Has (`components/StatusMark.tsx`, `macos.css` `.mac-status-marks`) |
| A flag appears, goes                     | Arrives in its place; fades                                                                                                   | `--motion-base` in, `--motion-exit` out                  | Fade only      | Has (`macos.css` `.mac-flag`; `LingeringList`)                     |
| A node that asks                         | The ripple, without end                                                                                                       | 2400ms, `--ease-standard`                                | Does not run   | Has (`orchestrator.css` `orchestrator-node-ripple`)                |

**Controls**

| Change                           | What moves                                                                  | Time, curve     | RM                                   | Today                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------- | --------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Hover                            | The ground                                                                  | `--motion-fast` | Stays                                | Has (`macos.css`, `shell.css`)                                                                                               |
| Press                            | The ground (a button: its fill's strength). Nothing scales                  | `--motion-fast` | Stays                                | Has (`macos.css`); the app also scales a button, which goes                                                                  |
| A switch                         | The thumb travels; the track's colour turns                                 | `--motion-fast` | The colour turns; the thumb is there | Has (`macos.css`)                                                                                                            |
| A field takes or loses the caret | Its edge turns to and from `--focus-ring`                                   | `--motion-fast` | Stays                                | Has (`docs/motion.md`, "hover, press, focus edge")                                                                           |
| A button becomes busy, and done  | Its glyph fades to the spinner and back; the button's width does not change | `--motion-fast` | Stays; the spinner stands still      | Has (`components/BusyGlyph.tsx`, `macos.css` `.mac-button-glyph`). A request card is busy as a whole and marks no one button |

**Conversation**

| Change                       | What moves                                                                             | Time, curve                                 | RM              | Today                                                                          |
| ---------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------- | --------------- | ------------------------------------------------------------------------------ |
| A message arrives            | It rises in at the transcript's end; the transcript follows it                         | `--motion-base`, `--ease-enter`; follow 167 | Fade; no follow | Has (`conversation.css` `conversation-rise-in`, `conversation/followGlide.ts`) |
| A tool row opens, closes     | Its own block grows from the row (what is under the click moves, nothing above it)     | `--motion-slow`, `--ease-standard`          | At once         | Has (the disclosure, `docs/motion.md` rule 4's exception)                      |
| The composer grows by a line | The composer takes its new height at once (it is typing); the transcript above follows | follow 167                                  | At once         | Has for the follow (`followGlide.ts`)                                          |

## References

See `docs/design/references.md` for what is taken from each source and
where it is applied.

- VS Code (MIT, github.com/microsoft/vscode; its UX guidelines and theme
  colour reference in github.com/microsoft/vscode-docs).
- Codicons (github.com/microsoft/vscode-codicons; icons CC-BY-4.0, code
  MIT), as shipped inside `monaco-editor`
  (`distribution/licenses/Codicons-CC-BY-4.0.txt`).
- Atom (MIT, github.com/atom/atom: One Dark and One Light UI;
  github.com/atom/autocomplete-plus), for how widgets are drawn, not for
  colour.
- GitHub Primer primitives (MIT, github.com/primer/primitives).
- From memory, not fetched: Apple's Human Interface Guidelines for macOS,
  Material 3, Fluent 2, and the chrome of Zed and Nova.
