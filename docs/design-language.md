# The design language

One language for every surface DevHub draws. It says what the tokens are,
**when a line is drawn, where things align, how tall things are and how a
state looks**, each once.

- The pictures: `docs/design/book/index.html` (open it from disk; light and
  dark). Every component with its measurements and states, and the whole
  window composed from them.
- The choices made, each with what was chosen and why:
  `docs/design/book/decisions.html`.
- What it takes from other guidelines: `docs/design/references.md`.
- Where each primitive is in the code: `docs/design/primitives.md`.
- Where the app still differs from it: `docs/design/checklist.md`.

Where the look is taken from: **VS Code for structure and completeness** (which
surfaces exist, the roles a token names), **Atom for how a widget is drawn**
(roomy rows, quiet secondary text, a soft selected row), DevHub's colours
from its themes. WCAG AA is a test, not a preference.

It is written once:

| What                                                                                 | Where                                                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| The tokens                                                                           | `apps/desktop/src/shell/styles/tokens.css`                                                 |
| The theme's anchors the tokens are written over                                      | `model/themes/theme.ts` `shellPaletteOfTheme` → `model/palette.ts` `paletteVariables`      |
| The primitives every surface composes                                                | `apps/desktop/src/shell/styles/macos.css`; the book shows them (The book, below)           |
| The Editor's view colours that are not UI (caret, matches, a diff's grounds, syntax) | `model/themes/monacoTheme.ts`, `editorRoles.ts` (`docs/themes.md`)                         |
| Motion                                                                               | `docs/motion.md` (the rules), `docs/pane-motion.md` (panes); section 11 lists every change |

### The book

How a part looks has one source: the component and the sheets the app loads.
The book draws no part a second time.

- **Its pages wear the app's sheets**, imported by relative path in
  `docs/design/book/book.css`, so a token or a rule changed in the app is
  changed in the book with nothing done.
- **Its parts are the app's components as they draw themselves**, kept in
  `docs/design/book/drawn.js` because a page opened from disk runs no React.
  A page asks for one by what it says of it (`DH.button({ … })`);
  `apps/desktop/src/designBook/` draws each and fails when a kept one is no
  longer what the app draws. `pnpm book` in `apps/desktop` writes them anew,
  and `drawn.css` with them: the themes' colours, and the app's own rules for
  a pointer or the keys, held still.
- **What is the book's own** is what a figure stands in: the page's frame, the
  captions, where a part is placed, the text in a terminal or a buffer, a
  stand-in web page, and what a "don't" puts on a part to make it wrong
  (`[data-wrong]`). `shell/styles/designLanguage.test.ts` holds that it names
  no colour of the interface and dresses no part.

No surface writes a colour, a type size, a spacing, a radius, a height, a
line or a duration of its own, and no surface restates a state.

## What it should feel like

DevHub is a tool held all day. It should feel like a good hand tool: it
answers at once, it is where it was left, and it is not noticed while the
work is. Five things make that, in this order; every rule below follows
from one of them, and a case no rule names is decided from them.

1. **The hand is never made to wait and never surprised.** An input acts in
   the frame it happens. Nothing takes the keyboard, or the place being
   read, by appearing. Nothing moves unless the person caused it or
   something arrived, and nothing under a state changes its size. (States;
   Motion; Response.)
2. **It says what is true, where the person looks.** What is on screen is
   current or says it is not; a wait never looks like a result; a refusal
   points at the mark that shows why. A look that could be taken for
   another fact is wrong even when it is pleasant. (Out of date; The wait;
   Content.)
3. **The content is the person's; the frame is DevHub's.** A page gets
   every key and every pixel it could want. The frame is one quiet chrome,
   and what it says of a page it says with a mark that takes no room.
   (Surfaces; Keys; Status bar.)
4. **One thing looks one way and means one thing.** One row, one picker,
   one focus mark, one wait; a colour, a weight and a motion each have one
   meaning. A second form for the same thing is a defect, even a better
   one. (Components; Colour.)
5. **Quiet until it matters.** Space before a line, ink before a colour, a
   mark before a word, and nothing to fill room. What is strong (the
   accent, a fill, a motion that travels) is kept for the one thing it is
   for, so that it is seen when it comes. (Lines; Controls; Motion.)

When two of them pull apart, the earlier wins: a notice does not take the
keyboard to be seen (1 over 5); a machine that does not answer is said
over its pane although the pane is the page's (2 over 3); the Sidebar's
selection changes its ground with where the keys are although that is two
looks for one row (2 over 4).

**Deciding what is not named here.** Ask, in order: is there already a
thing of this kind (then it is that thing, with another entry or another
place for its result); what does the person need to know to act, and which
existing mark says it; what would change size, place or the keyboard, and
can it not. If a new value seems needed (a colour, a size, a time), the
case is a role this language has not named: name the role here first, with
its reason, then use it.

## 1. Surfaces and separation

### The one rule

The window is one chrome with cards on it. Every edge is one of four things.
Which one is decided by how the two sides stand to each other, never by
taste or by which file draws it.

| The two sides are…                                           | They are parted by                                                                               | Why                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| **Parts of the frame** (chrome ↔ chrome)                    | **Nothing**: position and space.                                                                 | They are one surface. A line between two parts of it is a cut in one thing.              |
| **A page and the frame, a page and a page** (card ↔ chrome) | The card's **ground and corners**, and the **gap**: `--inset` of chrome.                         | A pane is an object on the frame. The space around an object parts it; a line would not. |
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
- **The gap** is `--inset` everywhere: between panes, and between the
  panes and the Sidebar, the strip, the status bar and the window's right
  edge. It is empty at rest. It is the resize handle: under the pointer
  and while dragged it shows a grip (4 × 32, the accent) and the resize
  cursor. It moves by what the pointer moves, stays where it is let go, and
  a press on it never moves the keys.
- **The focused pane**: its card's own edge turns to `--focus-ring`, 1px,
  drawn on the edge outside the card (on the chrome). Nothing else: no
  glow, no shadow, nothing inside the card, so what the page shows does
  not change it. This is the pane's own mark and not the control focus mark (States,
  below: 2px, counted inward), which is unchanged. Only while its tab has more than one pane and the window is key: a
  lone pane shows no focus edge, and a zoomed pane does (Zoom, below).
  While the window is not key (`data-window-not-key`, from the window's own
  focus: `shell/windowKey.ts`) the edge steps back and every caret is hollow,
  as on a Mac.
  Of a comparison's two sides only the one with the keys has a filled caret.
  Other panes are not dimmed: their carets are hollow (a hairline inside
  the cell, in the cursor's colour), a terminal's and the Editor's alike,
  from one answer to "this pane has the keys" (`shell/window/paneKeys.ts`:
  the document has the focus, and it is inside the pane). That is all a pane
  without the keys says of itself; the status bar shows the focused pane's
  items.
- **The handle** is what the pointer drags to re-lay the panes, and
  carries zoom and close. It is a handle, not a title bar: icons only, no
  title. It is **one element in two sizes**, `--inset` in from
  the card's top and right edges, as every box in a card, `--control-height-small` high, `--radius-small`,
  ground `--raised`, taking no height; its right edge never moves and it
  widens leftward.
  - **At rest it is a mark**, and only when the pane has state; a pane
    with no state shows nothing. The ground at 70% opacity (both themes),
    no elevation, one 12px glyph per state in `--primary`: a stack
    (layers), a shared page, a broadcast (in `--severity-warning`, a
    terminal that receives its tab's broadcast), a zoom (in `--accent`),
    in that order. 20 wide for one state, 36 for two, 52 for three, 68
    for four. A press on it goes to the page under it.
  - **Asked for, it is the handle**: opaque, `--elevation-float`,
    glyphs `--secondary`. From the left: for a stack,
    the layers glyph with the icon of the page beneath, then back to it,
    then detach; for a shared page, its glyph; for a receiver of a
    broadcast, its glyph (on; a press turns the tab's broadcast off); zoom
    (on while zoomed); close; and last the grip (dragged), at the right edge
    the handle widens from, where the grip is at rest: the pointer that opened
    the handle is on it already, and a press there drags. Small icon buttons
    (20), each named by its tooltip. 60 wide with no state, 134 with a stack, 174 at most.
  - **When**: once the pointer has rested (settled, 150ms) in the gap at the card's
    top right corner: above its top edge along the last 96px, or right of
    its right edge down the first 48; or on the grip by the corner
    (20 × 20); and while it stays in that corner,
    down to the handle's lower edge, or on the handle; while one of its
    buttons has keyboard focus; on the dragged pane during a drag. **The
    handle is asked for from the chrome and its own grip, never from the rest
    of the page**: a pointer over a card, on its way to whatever the page has
    there, never brings the handle, and crossing the gap (from the tab
    strip into a page) does not either. The gap is also the divider's grab,
    so a press puts an open handle away and nothing asks for one again until
    the pointer has let go and left the corners. The same for every kind of pane, an
    extension's page and its web frame included.
  - **Where to find it**: while the pointer is in a pane (over its card, a
    web page included, or in its corner of the gap), the handle's grip is
    by the card's top right corner, where the open handle has it: 12 wide, `--secondary`, in and out by `--motion-fast`. It
    takes no room and no press: until the handle opens, a press there is the
    page's. It
    goes when the handle opens and while a pane is dragged, and is not there
    for a pane alone that cannot be moved. The dots, not a bar: a bar in the
    gap is the divider's mark.
  - **Over the page**: the handle, the card's edge, the drop mark and the
    dimmed card are the pane's furniture over its content, at
    `--z-chrome`, so nothing a page draws inside (a raised box, a sticky
    heading) covers them.
  - **Motion**: width, the ground's opacity and the elevation over
    `--motion-fast` with `--ease-standard`, both ways; a pane with no mark
    gets the handle from zero width in the same place, its grip where
    the grip was. Reduced motion: no
    animation.
  - **What it covers**: the handle lies wholly over the card and leaves the
    gap and the card's own inset clear. At rest the mark lies over the last 3 columns (5, 7) of a terminal's first lines, which show through it at 1.9:1 (light)
    and 2.1:1 (dark): visible, not comfortable to read, so this corner never
    holds essential content. The open handle covers the last 8 columns (18 with a stack,
    20 at most) as a menu does: only because it was asked for, and only
    while the pointer is on it.
  - **The page's corner**: the grip is in it and asks for the handle, so a
    button there could not be pressed. What a page has in its top right
    corner makes room in one of two ways, each one token:
    - **a row across the page's top** (tabs inside a page, a toolbar, a
      group's members, the header of a subagent that fills the pane) ends
      before the handle at its widest: `--handle-room` at its end, at most
      half of a narrow page;
    - **anything else** (a column's first header, the find bar, a sheet or a
      popover over the page, text that scrolls) starts under the handle's
      line: `--handle-line` from the page's top. It keeps its whole width.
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
- **Dragging a pane** (by its handle's grip; `shell/pane/usePaneDrag.ts`,
  the places in `paneDrop.ts`).
  A pane has the grip whenever it has somewhere to go: another pane in its
  tab, or another tab. Only a lone pane in a lone tab has none. While it is
  dragged the card left behind dims in its place, every place it may be
  dropped shows the one drop mark (`--selection-focused` with
  `--drop-edge`, 1px of the accent), and beside the pointer stand its name and, in words, what letting
  go there does (「左に並べる」, 「入れ替える」), or that it does nothing and
  why (`shell/pageDrops/dragPicture.ts`: one mark and one picture for every
  drag). Escape gives it up. Each drop is a `pane` command, so the CLI does
  the same:

  | Dropped on                                  | It does                                       | As a command                                    |
  | ------------------------------------------- | --------------------------------------------- | ----------------------------------------------- |
  | a pane's left, right, upper or lower part   | splits that pane on that side                 | `pane move <pane> <side> --of <other>`          |
  | a pane's middle (the middle third each way) | the two swap                                  | `pane swap <pane> --with <other>`               |
  | within 24 of the tab's outer edge           | takes that whole side of the tab              | `pane move <pane> <side>` (`--tab N`: of tab N) |
  | a tab in the strip                          | goes into that tab, right of its focused pane | `pane move <pane> tab N`                        |
  | the strip's end                             | a tab of its own                              | `pane move <pane> new-tab`                      |

  **The middle is the page's first.** A page that takes what is dragged
  (`docs/page-drops.md`: an Agent on an Agent's page makes a group of them,
  on the group's page it joins) has the pane's middle, and says so; the
  words then name the key that swaps there instead (「Option を押すと入れ替え」,
  Control off the Mac), which may be pressed and let go of at any time
  before the drop. The sides are the layout's always.

  A tab the dragged pane stays over (320ms) is shown, so the
  place inside it is chosen the same way. A pane alone in its tab moves
  too, and its tab closes with it; the strip's end is not offered to it
  (it has a tab of its own), nor its own tab. **A tab dragged out of the
  strip** onto the panes puts all of that tab there, its panes as they
  are: on a pane's part beside it (`pane tab join N <side> --of <pane>`),
  at the tab's outer edge along that side (`pane tab join N <side>`); a
  tab never swaps, so a pane's middle is its page's, and where the page
  takes none its nearest side. The tab on screen is taken out the same way:
  the tab next to it comes up under it to be put beside, and if it is put
  nowhere it is on screen again. Along the strip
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
  edge the two cards share. It is the gap's width across, so it touches
  both cards, and `--space-6` along; square ends, no border, no
  shadow. It is the only thing drawn in a gap at rest.
- Its colour is `--bond`, a yellow with this one meaning: 3.4:1 on the
  chrome and 3.8:1 on a card (light), 12.2:1 and 11.5:1 (dark) in DevHub's
  own themes, and 3:1 at the least on any other theme's ground. It is not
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
  `--motion-fast`, out over `--motion-fast`, `--motion-refused` in all; under reduced
  motion the ground and ink only. A typed command or the CLI still gets
  the refusal as text where it was typed. The rule: a key refused because
  of a state that is shown points at the mark that shows that state.
- A key with nothing to do where it is pressed (no pane that way, no other
  pane in the tab to turn or size against, no closed tab to open again) is
  no failure and no notice: the edge of the pane with the keys is lit, 2px in
  `--focus-ring`, and nudges as the lock does. Typed, the sentence is the
  answer.

### Floats

Everything over something else: a picker, the command line, a menu, the
completion menu and its details, a hover, a tooltip, a notice, a dialog.

- One ground inside (`--raised`), parts parted by `--line-soft` dividers.
  Never a band of another ground inside a float.
- One of two elevations outside. `--elevation-float`: at the thing it
  belongs to (menus, completion, hover, tooltip, notice).
  `--elevation-modal`: over the window (picker, command line, dialog). The
  ring is part of the token; a float never also has a border.
- **`--float-width`** is the width a float grows to: a dialog, the
  completion menu's details panel, a menu, a status item's card. Every
  completion menu (the Editor's and the command line's) is that wide,
  whatever its rows say, so a label and its detail read whole and the menu
  does not jump as the rows change.
- **A float is inside the window, whatever it holds.** Its width is what
  it holds up to that width, and never more than the room where it is
  mounted (the box it is in, or, hung from what opened it, the window less
  the gutters); past that its text wraps. Taller than the room, what it
  holds scrolls in it. A float sized by its content alone is a defect: one
  long sentence takes it off the screen.
- **`--window-share`** is what a box that grows with its content takes of the
  window at most, before it scrolls: a field that grows as it is typed in, a
  request's band, a float over a control.
- **`--float-page-height`** is the one height of a float that holds
  an extension's page (a status item's card, "Status bar"): a page fills
  what it is given and has no height of its own.
- **A scrim only under a dialog**: a question that must be answered. A
  picker has none; it does not stop the person reading what is under it.
  Nor has a **panel**, which asks nothing: the shortcut help, the
  notification history, an Agent's MCP servers. It hangs where a picker
  does, takes the keys as it opens, and Escape or a press outside closes
  it (`components/shell/Panel.tsx`, whose layer the picker hangs in too).
- A question inside a conversation is not a float: it is a card in the flow,
  with a `--line` ring and no shadow, because it is over nothing.
- **Back to the end** (`components/BackToEnd.tsx`): while a view does not
  follow what goes on at its end (a transcript, a terminal's output), one
  small float at its foot, centred, 「最新」, or 「新しい出力」 where it is known
  that something has come. Nothing changes its height as it comes and goes.
- **What is over what** is one order, declared once (`tokens.css`, the
  `--z-*` tiers; `zIndex.test.ts`): inside a card (raised, sticky, the
  pane's furniture), then a pane's popover and menu, the status bar and its
  card, the Sidebar's float, a notice, a sheet (the picker, a dialog), a
  tooltip. A later one is over every earlier one, so a notice never covers
  a dialog and a tooltip is never under anything. A dialog waits for an
  answer, and what it would do must be read before one is given: a notice
  over it could hide the facts or the safe answer. A notice loses nothing by
  being under it: its time waits while a dialog or a picker stands, and it is
  whole again when that closes. Elevation does not
  add up: a float opened from a float has its own of the two elevations,
  not a stronger one.

### Every line there is

| Token           | Its one role                                                        |
| --------------- | ------------------------------------------------------------------- |
| `--line-soft`   | A divider inside one surface.                                       |
| `--line`        | The ring of an elevation; an in-flow card; an empty slot's outline. |
| `--line-strong` | A control's edge when it is stressed: a field under the pointer.    |
| `--focus-ring`  | Where the keyboard is.                                              |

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
flat and never glows, so the two are not taken for each other.
Nothing pulses: the glow comes and goes
with the edge's own transition. One fact draws both
(`AppModel.touchPage`; `PaneApp.tsx` `toucher`), for terminals, browser
views and Editor windows alike.

The Orchestrator's plan has lines of its own, because a node's edge is how
the graph is read from across the pane. They are these and no others, each
with its one width, and nothing outside the plan uses them:

| Line            | Drawn as                                                                            | Its one role                                                        |
| --------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| The pinned edge | 1.5px `--pinned`, inside the node's box                                             | A pinned task. Always drawn, over every other edge, selected or not |
| The asking edge | 1px `--line-strong` inside the box, a 3px `--selection-focused` ring outside it     | A task that asks the person                                         |
| The ripple      | a 2px accent ring going out from the asking node's outline (Orchestrator plan)      | The same, in motion                                                 |
| The unread edge | 1px dashed `--line-strong`                                                          | A task whose cards are not read yet                                 |
| The gate's line | 1px `--line`, no fill                                                               | A gate                                                              |
| A dependency    | 1.25px `--line-strong` with an arrowhead; 2px accent for the node under the pointer | An edge of the graph                                                |

Outside these, no dashed line (the status vocabulary's dashed ring is a
mark's shape, not a line), and no 1.5px or 3px rule.

## 2. Space and layout

### The scale

`--space-1` … `--space-8` (`tokens.css` has the steps). Outside it only 1px (a
line) and 2px (a focus mark; `--row-gap`, between two tabs or two rows of a
list that is chosen from; two small marks or small buttons side by side).

The scale is for the room between things. A thing's own measure is not on
it and is named where the thing is: a height (Heights), a width (Widths,
below), a glyph's size (Icons), the plan's grid (Orchestrator plan). One
half step exists: 6, the side padding of a shape 16 or 20 high that holds
one word (a flag, a tab group's chip, an item link), where 4 crowds the
word and 8 makes a pill of it.

### Two alignment lines

In every region, **boxes start at the inset** (`--inset`) and **ink
starts at the gutter** (`--gutter`: the inset plus a box's own `--space-2` of padding).

- A tab's shape starts on the inset of its region and its icon on the
  gutter. So do the status bar's words, a conversation's text, Settings'
  labels.
- The **label line** is one glyph and one gap further (16 + 16 + 8 = 40):
  tab labels, a picker's labels, a child row's glyph.
- **The Sidebar's column is the rail's**, not the gutter: its rows' shapes
  start 4 in, its glyphs 12, where the rail centres them (section 7,
  Sidebar), and its labels 36, so folding it moves no mark.
- A terminal's cells are boxes: the grid starts at the inset from every
  edge of its pane.
- **A float's inset.** Inside a small float the same rule holds one step
  smaller: the list is padded `--space-1`, so boxes start there and
  content at `--space-3` from the float's edge, on both sides. Everything in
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

| Surface                                                   | Boxes start at | Ink starts at                   |
| --------------------------------------------------------- | -------------- | ------------------------------- |
| The frame (title bar, Sidebar, strip, body, status bar)   | `--inset`      | `--gutter`                      |
| A card (a pane's page)                                    | `--inset`      | `--gutter`                      |
| The picker and the command line (a panel with a list)     | `--inset`      | `--gutter`                      |
| A float with a list (menu, completion, notice history)    | `--space-1`    | `--space-3`                     |
| A float without a list (notice, details, an in-flow card) | `--space-3`    | `--space-3`                     |
| A dialog                                                  | `--space-5`    | `--space-5`                     |
| A one-line chip (a tooltip)                               | —              | `--space-2` (`--space-1` above) |

| Box               | Height                                       | Padding                                                   | Inside                                                                                   |
| ----------------- | -------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Row               | `--row-height`, `--row-height-double`        | 0 by `--space-2`                                          | glyph box `--icon-size`, `--space-2` to the label                                        |
| Tab               | `--row-height`                               | `--space-2` before, `--space-1` after                     | icon `--icon-size`, `--space-2` to the label, close a `--control-height-small` box       |
| Tab inside a page | `--control-height-small`                     | `--space-2` before                                        | icon `--icon-size-small`, `--space-1` to the label, close a `--control-height-small` box |
| Button            | `--control-height`                           | 0 by `--space-3` (chip, quiet in a bar: 0 by `--space-2`) | a glyph `--space-1` from the word                                                        |
| Icon button       | `--control-height`, `--control-height-small` | none                                                      | glyph `--icon-size`, `--icon-size-small`, centred both ways                              |
| Field             | `--control-height`                           | 0 by `--space-2`                                          | a `--icon-size-small` glyph `--space-2` from the text                                    |
| Bar               | its own (Heights)                            | 0 by `--space-2`                                          | controls centred; `--space-1` apart; a field `--space-2` from the rest                   |
| Keycap, badge     | `--leading`, `--leading-tight`               | 0 by `--space-1`                                          | text centred                                                                             |

A glyph is centred in its box and boxes are what align. Text in a row or a
bar has equal room above and below. Two sizes of text on one line are
centred on the same line height. The right edge mirrors the left: whatever
ends a row, a bar or a float ends on the same line as what starts it. The
handle, a section's actions and a row's accessory all end at the row's
padding.

### Heights

Every bar and row is its text's line height plus twice a padding from the
scale. Nothing is given a height of its own.

What a token is worth is said in `tokens.css` alone: this document names the
token and says what it is for (`tokenLedger.test.ts`).

| Token                    | = line + padding                                  | What                                                                                                           |
| ------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--titlebar-height`      | the platform's                                    | The title bar (the lights are centred in it). Written by the window (`model/windowLayout.ts`), not by a sheet. |
| `--strip-height`         | `--row-height` + `--space-2` under                | The tab strip (a tab and the gap under it); a page's toolbar.                                                  |
| `--row-height`           | `--leading` + 2 × `--space-1`                     | A row of any list; a tab; the Editor's path line; a tool row.                                                  |
| `--row-height-double`    | `--leading` + `--leading-tight` + 2 × `--space-1` | A row with a second line; the picker's input.                                                                  |
| `--control-height`       | `--leading` + 2 × 2                               | A button, a field, an icon button in a bar.                                                                    |
| `--control-height-small` | `--leading`                                       | An icon button inside a row or a tab; a status item; a keycap.                                                 |
| `--statusline-height`    | `--leading-tight` + 2 × `--space-1`               | The window's status bar.                                                                                       |

**One density.** Every list has the same row height. If a compact density
is wanted it is one switch that sets `--row-height` to 24 and
`--row-height-double` to 40 for every list at once, and nothing else.

**Two pitches.** A list is one of two kinds, and its rows stand by its
kind, never by its component. A list that is always in sight and read for
how much of it shows (the Sidebar, a turn's tool rows) has rows that
touch: one every `--row-height`. A list that is opened to choose from (a
picker, a quick pick, a question's options, a panel's list, a sheet on the
phone), and the tabs, has `--row-gap` between rows, so the row the keys
are on reads as one shape among its neighbours.

### Shape

| Token             | For                                                                                                                                                                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--radius-small`  | A small button and a small icon button, a checkbox, a keycap, an item link, a status item, an inner tab, a mark's ground, a mark in running text (inline code, a skill), a row in a list padded 4 (a menu, the completion menu), a float over code, a tooltip. |
| `--radius-medium` | A row, a control (a button, an icon button, a field, a select, a segment), a tab, a menu, a hover, a well inside a card (a tool's body, a code block, a table, a picture).                                                                                     |
| `--radius-large`  | A panel: a pane, a picker, a dialog, a notice, a card, the composer, the person's message, a float that holds any of them.                                                                                                                                     |
| `--radius-pill`   | A badge, a flag, a place chip, a switch, a status mark, a dot, a pin, a meter's track and fill, a scrollbar's thumb, a drop line.                                                                                                                              |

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

**Rows of one list are one series, not two shapes.** The rule above is
about a shape and its container, and about two things of different kinds.
Rows of the same list may stand with no gap (the Sidebar, a menu, a turn's
tool rows) or 2 apart (a picker, the tabs): at rest a row has no ground,
so no two corners meet, and the ground a state gives is on one row, or on
the selected row and the one under the pointer. What a list keeps is its
distance from its container.

**What DevHub cannot clip.** A view the system draws (a web page, an
extension's frame, a window of the system's) does not take a corner from
the sheet. It is given the card's corner by its own means (the view's own
radius), and where it has none it stands inside the card: the card keeps a
foot of its own ground, the inset high, under it. A square corner of
foreign content on a rounded card's edge is a defect, in every pane and at
every size.

### Widths

A width that more than one surface has is a role, and is one of these. A
width that is one component's own (a tab's range, a field of Settings) is
said with that component.

| Token            | For                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------- |
| `--words-width`  | An empty state's sentence, the words beside a drag, a label over a web page; at most. |
| `--notice-width` | A notice, a page's own notices, the notice history.                                   |
| `--list-width`   | A picker's list beside its preview; a select's menu.                                  |
| `--float-width`  | What a float grows to (Floats).                                                       |
| `--measure`      | A column of prose.                                                                    |
| `--picker-width` | Every picker.                                                                         |

Everything else takes the width of what holds it. Where the window can be
narrower than a width, the width is a most, never a fixed size.

### Measure

Prose is never set wider than `--measure`: a conversation's column,
Settings' form and a dialog's text are centred columns of at most that
width with the gutter either side. A terminal and the Editor fill their
pane.

## 3. Type and icons

Two roles, one scale.

- **UI** (`--font-ui`, the system font): everything DevHub says.
- **Code** (`--font-mono`): text the person wrote or that keeps its
  columns. On the Editor's surfaces it is the Editor's font; elsewhere the
  terminal's. Every code-role rule sets `text-autospace: no-autospace`.

| Token            | Line                | For                                                              |
| ---------------- | ------------------- | ---------------------------------------------------------------- |
| `--text-heading` | `--leading-heading` | A page's heading.                                                |
| `--text-title`   | `--leading`         | A dialog's title; what is typed into a picker.                   |
| `--text-body`    | `--leading`         | The UI's text: every label, row, button, prose.                  |
| `--text-small`   | `--leading-tight`   | A row's second line, a status item, a detail, code inside prose. |
| `--text-caption` | `--leading-tight`   | A section heading, a badge, a keycap, a tooltip.                 |

Line heights are tokens (`--leading-tight`, `--leading`,
`--leading-heading`) so that heights land on the grid. Monospace text
is the exception: `--leading-code` is the terminal's line height
(`terminal_line_height`, as a multiple of the font size), so a block of
code in a page reads at the rows of the terminal and the Editor.

- **Three weights, three meanings.** Regular: text. Medium: a button's
  word, a summary. Semibold: a title, a section heading, matched
  characters, a count.
- **Nothing DevHub writes is italic.** Japanese has no italic, and a
  slanted Latin word beside it reads as a fault of the face. What is not
  final or not known (words dictation has not settled, a value not named
  yet) is in the quieter ink. Content keeps its own emphasis: Markdown's,
  and code's as its theme gives it.
- **A weight says what a text is, never the state it is in.** Selected,
  current, under the pointer, focused or unread, an item measures what it
  measured at rest: no state changes a weight, a size, a face or a
  spacing of type. A heavier label is wider: a tab would grow as it is
  switched to, the tabs after it would move, and a title that is cut would
  be cut at another letter. Those states are said by the ground, the ink and a
  mark (the table in "States"), which take no room. Guarded
  (`designLanguage.test.ts`, "no state changes what an item measures").
- **Two inks carry text**: `--primary` and `--secondary` (4.5:1 on both
  grounds, tested). `--tertiary` is for marks, placeholders and what is
  unavailable; never a sentence.
- **No upper-casing and no letter-spacing.** A heading in Japanese has no
  capitals. Hierarchy is size, weight and ink.
- The phone's page adds the touch screen's own (`--text-touch`,
  `--text-touch-title`, `--touch-target`).

**Japanese and Latin on one line.** The UI is Japanese with English names
in it, so every line is mixed, and a line must not show which script it
holds.

- **A line is as tall with kana as without.** The line height is a number
  on the root (`--line-height-ui`) and the leadings are lengths, never
  `normal`, which would take the taller ascent of the fallback face and
  move every row that holds a Japanese word (`lineHeight.test.ts`).
- **The space between scripts is the engine's.** `text-autospace` is on at
  the root of every window, so 「Issue をアサイン」 is spaced the same
  whether or not its author typed the space; it is off in the code role, in
  paths and addresses, and in a field while it is typed in
  (`textSpacing.test.ts`). The words themselves are written with the
  half-width space (`docs/ui-glossary.md`).
- **A line breaks between phrases** where the engine can
  (`word-break: auto-phrase`) in what is read as a sentence: a notice, an
  empty state, a tooltip. A name, a path or an address breaks anywhere
  rather than leave its box (`overflow-wrap: anywhere`).
- **A cut keeps the end that tells things apart.** A label is cut at its
  end. A path, and a title cut in a bar, is cut at its head: the file's
  name is what is looked for. A file's name longer than its place is cut in
  its middle, keeping its extension and the letters before it (`CutName`),
  in a tab, the file tree and a picker too. An address in the status bar's hint is cut in
  its middle, keeping its host and its end. Always with the one ellipsis
  (`…`), never clipped bare, and the whole text is in the tooltip.
- **Figures that change or stand in a column are tabular**, so a count that
  turns does not move what is beside it.

**Icons**: codicons (the copy Monaco ships; licence below; the sheet that
draws with them declares their font, so no page has the rules without it),
DevHub's own marks for what is DevHub's, Octicons for GitHub's states; in `currentcolor`,
tinted only by a severity or a status. `--icon-size` for a row's glyph,
a tab's icon, an icon button in a bar, always in a 16 column so labels align
whatever the glyph. `--icon-size-small` for a mark inside a control: a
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

Beside the anchors a theme gives the **colours that mean one thing**: the
statuses, `--pinned`, `--bond` and the tab groups
(`model/themes/meaningColours.ts`). Their hue is DevHub's in every theme,
because the hue is the meaning (green is idle and open, purple is done and
merged) and a terminal palette does not keep its slots to their names: a
theme whose green is a teal would draw idle and waiting alike. The theme
gives the tone: each is as quiet as the theme's own colours are and is
moved in lightness until it reads on the theme's ground, a status at 4.5:1
(it is also a word), a mark at 3:1. In DevHub's own two themes they are
exactly the colours `tokens.css` falls back to. The six groups are five
quiet hues and a grey, every other hue a step lighter with the grey between:
two groups side by side differ in lightness as well as in hue, which is
what is left of a hue to an eye that does not tell red from green. A
theme's severities are its own and may fall anywhere, so a group is kept
off them in DevHub's themes and not in every theme; a group's colour is
never drawn where a severity's is.

| Role            | Tokens                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| Grounds         | `--chrome`, `--surface`, `--raised` (the surface lifted), `--sunken` (the surface under a little ink)                |
| Ink             | `--primary`, `--secondary`, `--tertiary` (the same ink, weaker)                                                      |
| Lines           | `--line-soft`, `--line`, `--line-strong`, `--level-edge`                                                             |
| States          | `--wash`, `--wash-strong`, `--selection` (the ink), `--selection-focused` (the accent), `--focus-ring`               |
| A button's fill | `--fill`, `--fill-hover`, `--fill-pressed` (the ink, stronger each)                                                  |
| Severity        | `--severity-<s>` and its wash `--severity-<s>-wash`                                                                  |
| Status          | `--status-working`, `-waiting`, `-idle`, `-done`, `-error`                                                           |
| Bond            | `--bond`: the tie between two bound panes, and nothing else                                                          |
| Tab group       | `--group-1` to `--group-6`: a tab group's chip and the line under its tabs, inside a page's row of tabs; never alone |
| Over a web page | the `--over-page-*` set, the same in both appearances                                                                |

**A colour means one thing.** The accent says where the keyboard is and
what is on. A severity says something is wrong: one error is one red
everywhere (a squiggle, a gutter sign, an inline diagnostic, a failed tool,
a notice's mark, a destructive button), with its icon
(`.mac-severity-<s>`: a codicon, never a letter, a box or a word). A status
says what a page is doing. The bond's yellow says two panes are one. No surface, row or border is coloured for any
other reason.

## 5. States, once

Each state is one treatment, the same on every component. A component does
not restate them: it is a hit target (one rule in the primitives) and takes
them from there.

| State       | Treatment                                                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rest        | No ground of its own: its container's.                                                                                                                                                                                                                                                                                               |
| Hover       | `--wash`; a button: `--fill-hover`. Pointer only.                                                                                                                                                                                                                                                                                    |
| Pressed     | `--wash-strong`; a button: `--fill-pressed`, and one filled with a colour, the ink at that strength over its fill. The ground alone: nothing scales, sinks or moves under a press. It is there in the frame of the press (the way down is not eased; the way back is, at `--motion-fast`), because it is all the answer a press has. |
| Selected    | `--selection`. A tab too, its label in `--primary`. Never a weight.                                                                                                                                                                                                                                                                  |
| Current     | `--selection-focused`: the selected row of the list that has the keyboard; a control that is on (with the accent as its ink).                                                                                                                                                                                                        |
| Focused     | The element's own edge turns `--focus-ring`: 2px counted inward from its box (its border, if it has one, and 1px inside it). No offset, no gap, no change of size. Keyboard focus only; a field whenever it has the caret.                                                                                                           |
| Disabled    | `--tertiary` ink, no ground, no hover. Never the whole thing faded.                                                                                                                                                                                                                                                                  |
| Busy        | The spinner (12, `--status-working`) in place of the glyph or the mark. Nothing else changes.                                                                                                                                                                                                                                        |
| Waiting     | Something being read, not a control: the one wait (section 12, "The wait").                                                                                                                                                                                                                                                          |
| Out of date | What it is drawn from does not answer: it stays as it was, not dimmed, and says so in place (below).                                                                                                                                                                                                                                 |
| Error       | The severity's mark. A field: its edge and the note under it in the error's colour.                                                                                                                                                                                                                                                  |
| Unread      | An accent dot (8). Never a weight.                                                                                                                                                                                                                                                                                                   |
| Dragged     | `--dim-dragged` where it was; a 2px accent edge where it will land.                                                                                                                                                                                                                                                                  |
| Out of play | `--dim`: asked for and not yet so, or not usable for the moment. Nothing else changes.                                                                                                                                                                                                                                               |

**Strengths.** A colour is drawn at full strength or at a strength a
token names: the inks (`--ink-secondary`, `--ink-tertiary`), the lines, the
washes, `--ink-tint` (the colour as the ground of what is in a state)
and `--ink-colour-line` (the colour as a line beside words of that
colour, a link's underline); and, over the fill of a button filled with a
colour, the ink at `--ink-filled-hover` and `--ink-pressed`. A sheet does not mix a colour at a strength
of its own; the few that do (a chart's parts, what is drawn over a web
page, the Editor's marks for unseen characters) are counted by a guard
(`mixStrength.test.ts`), which lets no other in.

**Opacity.** A thing is drawn whole or not at all, with two exceptions,
each one token, and both mean "this is here, and out of play for now":
`--dim` for what was asked for and is not yet so (a message on its way, a
row closing or stopping, a message a rewind asks about), for what a drag
in progress cannot land on, and for a message's own actions where no
pointer can point at the message (a touch screen; with a pointer they are
not drawn until the message is pointed at or they have the keys); `--dim-dragged` for the source of a drag, fainter
than anything merely out of play, since it alone is not where it is drawn.
Opacity never says disabled (that is `--tertiary`), never says old (Out of
date) and never makes a thing quieter than its neighbours: a quieter ink
does. What fades as it arrives or leaves is motion, not a state. A guard
holds it (`opacity.test.ts`).

**Focus, selected and hover are three things.** Hover says the pointer is
here and changes the ground (`--wash`). Selected says this one of the set is
chosen, stays when the keys leave, and changes the ground (a fill). Focused
says the keys go here and changes the edge only; the ground keeps saying
hover or selected. There is one focus mark (`--focus-mark`) for a button, a field, a row, a
tab and a chip, so they read as one family. A pane's focus edge is not
this mark: it is the pane's own (1px, on the chrome outside the card;
Panes, above), because a pane is not a control. Nothing is ringed
from outside: no outline at an offset, no glow. The accent edge reaches
7.6:1 on the surface and 6.7:1 on the chrome in DevHub Light, 9.6:1 and
10.1:1 in DevHub Dark (3:1 is what a focus mark needs). On a button whose
fill is the accent or the error colour the same edge is drawn, and a 1px
gap of the ground's colour is cut inside it so that it shows (Controls).

**Out of date** is section 12's third rule drawn. When a machine does not
answer, everything drawn from it says so where it stands, from the one fact
(`WorkspaceWire.silence`), and stops by itself when it answers:

- **Its panes** keep their picture, undimmed: it is still what was there. Over
  the first line, at the inset from the top and the leading edge, stands one
  line (`MachineSilent`): what DevHub does about it, as the wait, and of when
  the picture is (「build に接続中… 12:34 時点の表示」), a float like any
  other (`--raised`, `--elevation-float`, `--float-width` at most, then it
  wraps, between phrases), `--text-small` in `--secondary`, `--radius-small`.
  It takes no height, since a band would lay a terminal out again, and is
  under the pane's handle: beside its mark at rest, covered at that end while
  the handle is open. In a terminal it also says that what is typed is not
  sent; that what went just before may not have arrived is in the tooltip.
  Where nothing moves until the person does something, it is words without
  the spinner, and the button that does it.
- **Its rows** say it too: the Workspace's in the place of its branch, whole
  in the tooltip; its Agents' marks are the one for "not known", since what
  they do now is not, and their tooltips say why. The Workspace's own mark,
  its terminals', is that one too, so a name that leaves the words no room
  does not leave the row saying nothing; it gives way while the row shows its
  buttons, beside which a dash would read as one more. An unread mark stays:
  that end is as true as it was. On the rail, the marks and the tooltips say
  it.
- **What is typed there is not kept.** A terminal lets a key go and moves
  nothing for it (the view, the selection), because one kept would be typed
  into another moment. A field of DevHub's own (a composer) is typed in as
  ever: what is written there waits for the person's send.

**Nothing takes the keyboard by appearing.** What appears or becomes ready
(a failure and its button, a page, a composer that can take input again) takes
the keyboard only where the keyboard already is: in its own region, or nowhere
and its region is the one last placed. From a field someone is typing in it
takes nothing. One check answers it (`mayTakeFocus`,
`docs/window-and-pages.md`).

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
- **How it is said is one voice** (`docs/ui-glossary.md`): Japanese, with
  the words that work as names left in English; a label ends in a noun or
  a verb's plain form (「設定を開く」), a question asks 「〜しますか？」, a
  message to the person is in です・ます, and one surface never mixes the
  two. It is calm: it does not apologise, exclaim, praise or blame, and it
  names the thing rather than "it" or "the operation".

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
- A line that does not fit is cut at its end with an ellipsis, and the row
  keeps its height. The exception is a **second line that is a sentence to be
  read whole**: what a menu's row does, before it is pressed, and why a
  picker's row cannot be chosen. It wraps, and the row grows by its lines
  with `--space-1` over and under them (what a row of two lines has). The
  label stays one line.
- A child row is indented by one glyph and one gap (24). No connector lines and no tree guides: the indent says the level.
- An unavailable row is `--tertiary` and says why on its second line, whole.
- Matched characters are `--weight-semibold` in the accent, in both lines.

**A picker's rows are one line**, the title, unless one of them has more to
say than it: then all are two. The glyph and the keys are centred on the row.

### Sidebar

- On `--chrome`, `--sidebar-width`, padded `--space-1`. No line on any edge.
- **Its rows touch**: one every `--row-height`, with no gap, unlike a
  picker's. There is one density and it is the compact one: the Sidebar is
  read for how much of it is in sight. Only the Orchestrator and its work
  are set off, by 2px under them.
- A section has a **heading** (`--text-caption`, semibold, `--secondary`, a
  row tall, `--space-3` above) and the section's actions are **on the
  heading's row**, at its end. Never in the air between rows.
- **Every row is one line**, at `--row-height`: there is one density and no
  setting for it. The branch stands beside the Workspace's name
  (`--text-caption`, `--tertiary`), fades where the row's marks begin, and
  is the first thing to go.
- **Its marks are the two sizes.** What the row is leads it, at
  `--icon-size`. An Agent's row leads with its status mark in the same
  column, because the rail is that column alone; asleep, the mark is in
  `--tertiary`. Its name follows, then what it is doing, as the branch is
  set. At the row's end are marks
  of `--icon-size-small` (the Issue, the pull request, the Orchestrator's
  status) and a count, which is the badge. A pull request's own two marks (a
  conversation waiting, CI that failed or runs) hang past its button's
  corners and cover none of it.
- **It folds to the rail and is never hidden.** The rail is the glyph column
  alone, `--space-3` either side of it (40; as wide as the traffic lights
  where there is no title bar): what is open and which Agent wants the
  person are still read there. A count sits at the corner of its row's
  glyph. The person folds and opens it (`toggle_sidebar`); the window's
  width does neither.
- The selection is `--selection`; `--selection-focused` while the keys are
  in the Sidebar.
- With nothing open: one sentence on the label line, `--secondary` at
  `--text-small`.
- **Compact mode's float** (the rail grown over the content while the pointer
  is on it) is a card
  square on three corners: its leading side stands on the window's edge
  and its top against the title band, so only its foot's trailing corner
  is `--radius-large`.
- **The Orchestrator's work** is under its row, in one column with no
  headings: each Workspace it manages as the one row, its Agents under it
  one level in, as anywhere else in the Sidebar.
- **Usage is pinned at the Sidebar's foot**, one line per provider in use:
  its name, a track of `--space-1` (`--wash`, filled in `--secondary`) and
  the share used, at `--text-caption` in `--tertiary`, tabular figures. Near the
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
  apart); the title (`--text-body` semibold); then the bell and Keep awake.
- **The title is centred in the window** and does not move for anything
  beside it. Short of room it is cut, in its head first, and never pushed.
- A control that is on is **lit**: `--selection-focused` under the accent,
  its count or word at `--text-caption` semibold beside the glyph. A control
  with a word loses the word, not the glyph, when the bar is short of room.
- **The keys of a sequence that waits for its next one** (`⌘Q …`) stand
  after Forward, lit the same way, once the person has paused on them
  (`--wait-after`), and go as the sequence ends. A title too long to leave
  them room is cut further. With the title bar hidden they are in the band over the
  Sidebar.

### Tab strip and tab

- The strip: `--strip-height` on the chrome, padded by the inset, tabs at
  its top 2px apart; the 8px under them is the gap to the panes. No line
  under it or between tabs. **The strip is there with no tab too**, so
  that opening the first or a second one moves nothing under it.
- A tab is the one row laid sideways: `--row-height`, `--radius-medium`, 96
  to 220 wide, padded 8 before and 4 after. The icon (16: the kind of its
  focused page), the label (`--text-body`), a detail (`--text-small`, the
  number that tells two equal labels apart), then the close (the small icon button),
  seen on the current tab and under the pointer.
- **What a tab is called** (`model/tabNames.ts`): the name the person gave;
  without one, its focused page's. **A tab comes with its name**, and so at
  its width: a terminal's is told before its shell runs (`PageKindPort.called`).
  Where there is no room, what its
  neighbours say too gives way first (a path's folders, the program in
  `bash · api` beside `bash · web`), at its start; what tells it from them
  is cut last. Files of one name are told by their paths from where they
  part, equal names by their number in the strip's order.
- **The current tab** is filled with `--selection`: the neutral selection,
  because the keys are in a pane, not in the strip.
- **Unsaved**: a dot (8) where the close is, until the pointer is on it;
  the close's square says this and nothing else. **How git has the file** of
  its focused page is the name's colour, the file tree's: changed, added or
  untracked, in conflict (the severity's error); the tooltip has the word. **What its Agent is
  doing** (working, waiting for the person, unread) is the Sidebar's mark
  for it, in the icon's place: one component, so the strip and the Sidebar
  say the same, and no state changes what a tab measures. These are the
  Sidebar's marks; tabs have no vocabulary of their own. The one fact that is a tab's alone, that it broadcasts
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
  no corners. `--statusline-height`, padded by the inset, so the first
  item's box starts on the cards' left edge and the last ends on their
  right edge, and ink starts on the gutter.
- **Vertical**: 32 from the lowest card's bottom edge to the window's,
  never 8 + 24 + 8, and the bar is centred in that band: 4 under the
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
  for every kind of page: DevHub's own and an extension's.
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
  leaders' reports, hold the Orchestrator's instructions). **What
  Agents may do is its holder's**, and stands on the holder's page: what
  a terminal lets Agents do with it on that terminal's page, what an
  Agent may do (with the browser, with secrets, with ssh) on that
  Agent's page (its conversation or its terminal). Each is one item:
  the holder's glyph (the terminal's, the browser's), 許可 and how many
  grants are on, or 許可なし; its card is a menu of checked rows
  (below). **The item is as short with every grant on as with one**: an
  item that lists what is on grows with each grant added, takes the
  bar's room and then leaves the bar for want of it, so the one item
  that says an Agent has everything is the one that is gone. Which
  grants are on is the item's tooltip and its card. A tooltip or an
  item's own card hangs over the item, `--space-2`
  above the bar.
- **An item's card** is the bar's one popover (`StatusItem.card`,
  `StatusBar.tsx`): DevHub's own (GitHub's on the Orchestrator) and an
  extension's page (a server that declares `statusPage`) are the same
  card. It is `--raised` with `--elevation-float` and `--radius-medium`,
  `--space-2` over the bar, hung from its item's edge on the item's side
  of the bar's middle (right of it: the card's right edge on the item's
  right edge, growing left; left of it, the other way). Its **tail** is
  the card's ground, `--space-3` across and `--space-2` deep, filling the
  gap down to the bar with its point over the item's middle: what the
  card is of is read without looking for it. **The card is inside the
  window, whatever it holds** (`statusBar.css`): at most `--float-width`
  wide and never wider than the bar between its insets; at most as tall
  as the room over the bar, where what it holds scrolls under the card's
  corners (the card itself clips nothing, since its tail hangs outside
  it). A card with less room on its item's side than it is wide gives
  way along the bar, only as far as it needs to be whole between the
  insets, and its tail stays over the item's middle (`fittedPlace`,
  `StatusBar.tsx`); it is placed by its own drawn width, and again when
  the bar or its item changes size. What a card holds states the size it
  would like and is laid out in the card's box: it never sets the card's
  limits.
  A card of independent on-or-off choices (an Agent's grants, a
  terminal's) is the menu of checked rows (`CheckMenu`,
  `shell/components/CheckMenu.tsx`): a heading saying what the rows are
  of, then one row each, its check in the glyph box, its effect as the
  second line, wrapped (the row, above), whose word the check is as the
  accessory (設定から, ここで許可, ここで外した); one press checks or unchecks
  one, and the card stays open. Where something was set on the holder
  itself, the last row, under a divider, puts it all back to the settings. The auto actions' menu is the same rows
  in its own float. An extension's page in it is one size,
  `--float-width` by `--float-page-height`, never more than
  the card has room for, and wears the card's corners; DevHub draws the
  card, the page inside is the extension's, as in its pane. **One card at a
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
- **One width.** Every picker is `--picker-width`, with a preview
  or without: room for a preview beside the list is set aside from the
  moment it opens, whether or not one ever comes, so neither rows read
  later nor a preview that comes partway (or never) widen or narrow it
  (what does not fit wraps, is cut or scrolls inside). With a preview the
  list is `--list-width` and the preview the rest, parted by a soft divider; without
  one the list takes the width. Never wider than the window less the
  gutter each side; when that leaves under 720, the preview is left out
  and it is the list alone. Between 720 and 960 the preview is what
  narrows, to 320 at 720, and never under that: where there is less the
  list gives way. A panel with a picker's bands (the MCP servers) is as
  wide, with the same two columns. Its second column is acted on, not
  read, so under 720 it is not left out: it goes under the list, each the
  panel's width.
- **Whether it has a preview** is a fact of its source, declared where the
  picker is opened (`PickerProps.preview`: `"none"`, `"rows"` or the
  source's own `aside`), never read from what the sheet holds: not from
  the rows, a listing or a preview that comes. A source with a preview
  has its column from the first frame, empty until there is something to
  show and on a row that has nothing; one without never has it, and a row
  of such a source that carries a preview is not drawn with one. So the
  inner split is the one the sheet opened with, as its width is.
  With a preview: the tab picker (its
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
  gutter, stand while nothing is typed; a query ranks across the groups and
  has none. The current row is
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
- **Scope** (optional, `PickerProps.scope`): what the list is of, where that
  can be chosen (`/resume`: this project's sessions or every one's; grep:
  what `.gitignore` leaves out too). One segmented control under the input,
  its boxes from the inset, there from the first frame; `picker:scope` takes
  the next.
- **Foot** (optional): what the keys do here, `--text-caption`, under a soft
  divider; padded `--space-2` by the gutter (36 tall with its keycaps),
  hints `--space-3` apart, the first keycap on the gutter.
- **Keys** are one table everywhere: Down and Up (Ctrl-N, Ctrl-P) move and
  wrap, Page Down and Page Up move a page, Return chooses, Command-Return
  and Command-Shift-Return choose the other ways the entry names, Escape
  cancels or goes back, Tab puts the row's path in the field to go on from
  (where rows are folders), and the resume key reopens the last picker as it
  was closed. Once a row is taken the picker takes no key but Escape, which
  then leaves it, as a press outside does: what was asked for goes on.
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
  - **The list is what the line can be**: the command lines run before,
    newest first, each once, kept across restarts; and, as one types, those
    that match and the commands that do, by their Japanese name, their
    English name and their id, in one ranking. One-line rows: the line in
    the code role, what the command does in `--secondary`, its key at the
    end. Nothing is selected until a key selects, so Return runs exactly
    what is typed.
  - **Completion** is the one completion menu (below), opened at the caret
    over the list by Tab. It ranks commands as the list does; after a
    command and a space, the candidates are that argument's. Choosing a
    candidate puts it in the line and runs nothing.
  - **No preview side.** What a command is (its name, its English name,
    its usage, what it does, its keys) is the completion menu's details
    panel, a float beside the menu as an editor's completion docs are,
    for the candidate selected. The line never widens for it: it is the
    list alone, every picker's one width (`--picker-width`), whatever is
    typed or selected.
  - **Keys.** Down, Up, Ctrl-N and Ctrl-P go to the completion menu while
    it is open, and Tab or Return puts the selected candidate in the line.
    With it closed the same keys select rows of the list, Return on a
    selected row runs that line, and Tab puts it in the field to be edited.
    With nothing selected, in the menu or in the list, Return runs what is
    typed. Ctrl-E closes the menu. Escape leaves and runs nothing.
- **What is not a picker.** A question with buttons (closing with work
  unsaved, removing a worktree, trusting a folder, reviewing text before
  it is sent, a rename) is a dialog. The notice history is the bell's float
  (Notice and notice history): its entries have buttons, so it is not a
  list of rows. A select's menu is the menu under its
  control.

What each of the app's sheets is:

| Sheet                                                                                   | Is                                                 | Preview                                                           |
| --------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- |
| The Editor's files, buffers, grep, symbols (`editor/page/picker/`)                      | Picker source                                      | The file's buffer at the match or the symbol                      |
| `QuickPick` (a page's or an extension's quick pick, the palette)                        | Picker source                                      | By each row's kind; a command has none, so usually the list alone |
| `AgentPicker` (`FolderAgentPicker`, `AgentProfilePicker`: the folder, then the profile) | Picker source, two steps                           | A Workspace that is open: its tabs. A folder or a profile: none   |
| `TabPicker`                                                                             | Picker source                                      | The tab's page (its panes)                                        |
| `ChordHelp` (every key)                                                                 | Picker source, in groups                           | None                                                              |
| `RecentlyClosed`                                                                        | Picker source                                      | The page as it was, where DevHub still holds it; otherwise none   |
| `ThemePicker`                                                                           | Picker source                                      | None: the window itself takes the theme under the current row     |
| `AgentActionsSheet`                                                                     | Picker source                                      | The text the action sends                                         |
| `IssueAssignmentPicker`                                                                 | Picker source                                      | The Issue: its state, title and body                              |
| A select's menu in Settings (`settings/controls.tsx`, the picker's `anchor` form)       | Float: the menu under its control                  | None                                                              |
| `AgentRename`                                                                           | Dialog with one field                              |                                                                   |
| `CloseConfirmation`, `WorktreeClose`, `VoiceConsent`, the socket change in Settings     | Dialog                                             |                                                                   |
| `TrustReview`                                                                           | Dialog (its facts, a checkbox for each of several) |                                                                   |
| `InjectionReview`                                                                       | Dialog (a multi-line field)                        |                                                                   |
| `NotificationHistory`                                                                   | Float: the notice history under the bell           |                                                                   |

### Completion menu and its details

One rule for every source (an LSP item, a command, a setting, a value), in
the Editor and on the command line alike. An input that is not the
Editor's has the option list instead (below).

- **The menu**: a float (`--elevation-float`, `--radius-medium`, padded
  `--space-1` on every side) of the one row at `--row-height`,
  `--radius-small`, so no row touches the menu's edge. One width,
  `--float-width`, whatever the rows say (narrower only where there
  is no room), in the Editor and on the command line alike: no menu sized
  to its content, none widened for one place.
- **The kind**: a 16 square (`--radius-small`, the kind's colour as its
  wash) clear of the row's edges, holding a 12 glyph in the kind's own colour (the colour the buffer
  gives what the kind names: `monacoTheme.ts` `KIND_TOKENS`), in the 16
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
  (`show_page:alice/review-relay`); what it does (its title:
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
Each part padded `--space-2` by `--space-3`. 240 to `--float-width` wide, as tall as its
text, text, never shorter than the menu; no line is cut until the panel reaches
the room there is, then it scrolls (`monaco/load.ts` `fitDetails`).

**The option list** (`components/OptionList.tsx`) is the exception to the
one menu: what an input that is not the Editor's offers. A composer's
commands and skills, the handles a group's message names, the servers of the
MCP panel. The menu above is a part of Monaco and stands only in an Editor;
a composer is a field with pictures, an input method and a height of its
own, and making it an Editor to have the menu would cost all of those
(`docs/decisions/window.md`, 4). So there are two lists and no third (a
picker's results are the picker itself, not something its input completes).

- Rows of the one row, `--row-height`: the name in the code role, whole; its
  hint after it, at most 40% of the row; its description in what is left,
  each cut with an ellipsis. Or, on every row of a list, a glyph and a
  second line.
- What a cut description goes on to say is under the list, past a soft
  divider, for the highlighted row alone: a list over a composer is as wide
  as the composer, so there is no room beside it for a panel.
- Its keys are the one picker's (`picker` in the binding table): a row on or
  back, wrapping, a page, and Tab and Return take the highlighted option
  (`optionKey`). Its rows are the picker's too (`ListRow`), in the picker's
  order (`model/picker.ts` `bestFirst`); a press takes the one pressed and leaves the keys in the
  input. Over a field it is a float; in a panel it is the panel's column.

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
  the person types (a prompt, a composer); a notice does not sit on it, nor
  on the status bar. Where the window is too small for all of them, fewer
  are shown (the one the person is in, then the newest) and a line under
  them counts the rest (「ほか 2 件の通知」); those wait, their time too, and
  come up as the others go.
- Its parts: the **mark** (the severity's icon in its colour on its wash, a
  20 square, `--radius-small`); the **summary** (`--text-body` medium) on
  the mark's line; the close (small icon button); the **detail**
  (`--text-small`, `--secondary`) under the summary; then **actions** on a
  row of their own ending at the right, the notice's own answer last. They
  are default buttons: a notice never has the keys, so it has no primary.
  Every way on it offers is such a button, however many: in a question the
  safest is first. When they do not fit they stand in a column in the same
  order. 「詳細をコピー」 answers nothing and is the one quiet button, under the
  detail it copies. No action closes the notice: that is
  the close's (「今はしない」, where the notice asks for something, is the close
  in words), and an action that closes something names it
  (「エージェントを閉じる」).
- **On screen its words are cut**: the summary at three lines, the detail at
  six, with an ellipsis. The notice history has them whole.
- **Severity is the mark only.** No tinted border, no tinted ground, no
  tinted sentence: what failed is said in the ink of its place, after the
  severity's mark. In a line of text that is one part
  (`.picker-note-failure`, `macos.css`): the error's mark, then the
  sentence in `--primary`; the warning's mark (`data-level="warning"`) for
  something missing that stops nothing yet.
- **Levels**: the app's two (`NOTICE_LEVELS`, `model/notice.ts`).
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
- **The same thing said again is the same notice.** A refused key pressed
  again while its notice is up answers with that notice: it moves once and
  its time starts anew. There is never a second copy.
- **A standing note is said once.** What waits for nothing and may stand for
  good is told in a notice once for each state of its cause, across restarts,
  and stands in its own place: a page of Settings, the Editor's status bar
  (`docs/window-and-pages.md`).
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
page's own, and no float over it. (That the page is out of date is no
notice: section 5. Nor is what stands about an Editor's file, a choice only
the person can make: the notice's own parts over the last lines of its text,
at the trailing edge, with no clock, until it is made or put aside (×); the
status bar's word for it, 競合, brings it back.)

- **The notice, as every notice is**: its summary starts with the page's
  name; its first button is 「そのページを表示」 while the page is not in
  view, then the page's own, its
  own answer last. On screen once as it is first said, then in the
  notification history for as long as the page declares it; the same key
  updates in place. A notice its page withdrew (its page made again, an
  Agent of a pool shown again) and declares again as it was returns to the
  history, not to the screen.
- **Levels** are the app's two (`NOTICE_LEVELS`). Severity is the mark only.
- **Close**: where the page lets the person put it away, putting the toast
  away (×, Escape) or clearing the history is the page's close.
- **In a window of its own** (Settings, the Task Manager, the Token
  Manager) the page's notices are a row of their own under the page, the
  inset in from the window's edges: the toast's parts on `--raised` with the
  level's edge, no shadow, as it floats over nothing; no clock, the close
  where there is one. It covers and moves nothing. On the phone they are
  that document's own stack under its bar, on the float's ground.

### Dialog and questions

- **A dialog**: a question that must be answered. A float at
  `--elevation-modal` over `--scrim`, `--float-width` wide, padded `--space-5`. The
  title at `--text-title` semibold; the body in `--secondary`: the one
  consequence, nothing else (Content, below); its answers in the order
  below.
- **Facts** (`Facts.tsx`): what a question is about beside its sentence, as a
  label and what it is, in two columns: `--text-small`, the label in
  `--secondary` and no wider than 40%, the value in `--primary`, whole, each
  of several on its line; what the value cannot say under it, in
  `--secondary`. **What is used of a machine** (`Reach`: a command run, a
  folder handed over, privileges) comes before every other fact, together on
  the warning's wash with its mark and one sentence that says what they are.
  What DevHub cannot read of it is said there too, as loud.
- A question with a list is **the picker**, not a dialog with a list in it.
- At most two answers and a cancel; more is a list.
- A question in a conversation is a card in the flow.
- One the person put up has the keyboard at once. One that comes up by itself
  takes neither the keys nor the press they are in the middle of
  ([`window-and-pages.md`](window-and-pages.md), "The keyboard"), and is
  drawn the same meanwhile: nothing counts down.
- The answer that has the keyboard draws the focus edge however the question
  was put up, by a key or by a press: it is what Return takes.
- A key held down answers nothing: it was pressed for what was there before.
- **One question per thing.** Asked again while it stands, it is the same
  question, with the focus and what was typed as they are: it comes to the
  front and moves once, as a notice said again does. It goes by itself when
  what it asks about is gone.
- **No key acts behind it.** While a question has the keyboard, a key of
  DevHub's that would act on the window does nothing there, and the question
  moves once to say why. A picker the person opened is no question: the key
  that opens another goes on.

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
  on what Return takes (Controls, below). It is one rule wherever DevHub
  asks (`answerKey.ts`): with no modifier, or `field:submit`; a new line in a
  field of several lines; the control's own on a button, a list, a
  disclosure or a link; nothing while it is held down.
- **A row that refuses says so** (`refuses`), and its role follows from that
  (`answerRole`), never from where it stands among the rows.
- **The order is made in one place** (`AnswerRow`, by each answer's role),
  never by a sheet: a card's answers are in the order they are read out.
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
  request card's written answer, what asks once more under a message or a
  background task (`Confirm.tsx`: its press put it up, so it has the keys,
  on Cancel), a queued message being changed, the details composer's quick
  replies, a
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
  Disabled is a weaker fill (`--wash`; a quiet one has none) and
  `--tertiary`, and does not answer the pointer.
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
  `--control-height`, glyph 16, `--radius-medium`. In a row or a tab:
  `--control-height-small`, glyph 12, `--radius-small`. No fill at
  rest; glyph `--secondary`.
- **Field**: `--control-height`, padded `--space-2`, `--radius-medium`,
  **a well with a quiet edge**: `--field` (the ink over whatever the
  field stands on, so the same step on a card, the chrome and a float)
  with a `--line` hairline. The edge is what says "type here" when the
  field is empty and what tells it from a button, which never has one.
  Hover: `--field-hover` and a `--line-strong` edge. With the caret, the
  edge is the focus mark. In error: the error's edge and a note under it.
  Disabled: `--field-disabled`, a `--line-soft` edge, `--tertiary` ink. The
  composer is the same form at `--radius-large`. One for a message grows
  with it (`.mac-field-grows`) up to `--window-share`. A select or a combobox is a field with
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
- **What an icon-only button is called** is its accessible name and its
  tooltip, the two from one helper (`named` in `shell/components/named.ts`),
  so none is without a tooltip. Two places have none of their own: a button
  in a row of the Sidebar, whose row's tooltip says it, and one in a tooltip.
- **Where a key is told.** A control's face carries its name and nothing
  else: no keycap, no `kbd`, no "(d)" inside or beside a button, an icon
  button, a tab or a chip. A card's answers are the one exception. A key is told in exactly these places: the
  control's tooltip (the name, then the key in brackets, from the one fact
  that binds it — the bindings in effect, so a key the person rebinds is
  the key it names — never a literal of its own; where several run it, the
  one that works where the person is first, `toPressFirst` in
  `model/keybindings.ts`); a menu row's trailing key
  column; the foot hints of a picker, the command line and a composer; the
  chord help; Settings' keyboard page; a prompt that only the keys
  answer (the Editor's question), where the key is the answer and not a
  button's ornament; the answers and options of a card, while it has the
  keyboard (`data-key`, `requestKeys.ts`), whose digits answer the Agent at once
  and must be seen to do so, in the button's own ink, after a label that stays
  in the middle whether its key is drawn or not (`.mac-button[data-key]`: as much
  room before it as the key takes; stacked in a column, the label at the leading
  edge and the key at the trailing one); the key that goes to such
  a card, on its first line, while the composer has the keyboard; and,
  where nothing is yet (an empty Workspace, an empty unnamed buffer), the two
  or three that matter there, name and key in two columns (`KeyHints.tsx`),
  gone once something is. The keycap is for those. Wherever it is told, a key
  is written one way: the Mac's symbols on a Mac (`⌘Q b`, `⌃D`, `⎋`), the
  names printed on the keys elsewhere (`Super+Q b`, `Ctrl+D`, `Esc`). The
  keys themselves work wherever the control is shown.
- **Menu**: a context menu is the system's own. A tab, a pane's handle and a
  terminal's text each have one, made of the lines the keys run and named as
  the key help names them (`shell/pane/paneMenu.ts`); a program that asked
  for the mouse has the terminal's right button, and Shift or Alt gives the
  menu. A menu DevHub draws is the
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
  From the right: what the terminal lets Agents do with it, the grants'
  item ("Status bar").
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
- **Working**: the spinner and one phrase at `--text-small`, then its facts,
  each whole or not at all.
- **A question or a permission**: a card in the flow (`--line` ring,
  `--radius-large`, padded `--space-3`): the question medium, its
  consequence in `--secondary`, buttons ending at the right.
- **Composer**: a field the size of a panel (the field's well and `--line`
  edge, `--radius-large`, padded `--space-3`; the focus edge with the
  caret).
  Under the text a bar of quiet buttons and, at its end, send: the icon
  button on the accent. Too narrow for a setting's value and the buttons on
  one row, the buttons take the next row's end; no value is cut for them.
- No dashed borders, no left rules, no tinted bands.
- **Status items**: its switches, as toggles from the right (hide the
  leaders' reports; direct talk, on an Agent the Orchestrator runs), quiet
  at rest. Nothing from the left. Two things lie over the conversation's
  text: the line of a machine that does not answer (section 5, "Out of
  date"), and, while the transcript does not follow its end, the way back to
  it ("Floats", Back to the end). Nothing is a band across it.

### Browser page, and tabs inside a page

Web tabs live inside the browser page, as buffers live inside the Editor:
the window's strip holds DevHub's tabs only.
A browser registers no status items: its load state, zoom and container
are said in its own toolbar and tab groups, beside the address they are
about.

- **Tabs inside a page** are the lesser level of tab, drawn one way for
  any page that has them. A row `--row-height` high at the card's top: the
  page's inset above and beside, then tabs `--control-height-small`
  high, 2 apart; `--radius-small`, `--text-small`, a 12 icon. The current
  one is on `--wash` with `--primary` ink, not the selection's fill, so the
  strip's tab stays the stronger mark.
- **Width**: every tab the same, an equal share of the row, at most 160
  and at least 64; a title cuts at its end; the close takes room only on
  the current tab and under the pointer. Under 64 the tabs furthest from
  the current one leave into a count after the "+", which opens the picker.
- **The row's end** keeps its last 188px clear: the pane's handle is in
  that corner (174 at its widest), never over a tab.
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
  full), and the rest in a menu. Short of room ("A narrow pane"), the words
  for who drives it leave, then the container's and the driving button's,
  then the system browser, the comment, Forward, Reload and Back, each into
  the menu beside the new tab. A `--line` hairline under it in both
  themes (foreign content).
- **The web content** has the card's corners (`--radius-large`). It is a
  native view the document cannot clip, so the rounding is the view's own
  border radius, given with its place from the card's computed one. A view
  is rounded at all four corners or none, so the two under the toolbar are
  rounded too: the toolbar's line goes round them with the page, and the
  toolbar's ground fills what is beside it. The page's still is the same
  shape.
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

A window of its own, a toolbar on `--chrome`
with the sections as a centred row of tabs (a glyph over a caption, the
current one on `--selection` with its glyph in the accent; where the window
is narrower than they are, each is its words' width, so none leaves it), and
under it the section's page on `--surface`. The page is one column of at
most `--measure`: groups under `--text-caption` semibold headings
`--space-6` apart; the tab names the section, so the page has no heading. A
fact is a line too, its value ending at the line's end, its first line on
the name's baseline however it wraps. A setting is
a line: its name, a sentence under it at `--text-small` where it adds
something, its control at the line's end; lines parted by soft dividers.
No box around a group. A value the file has wrong is the field in error; a
problem with the whole file is a strip on its severity's wash. A list in
the form with nothing in it is one plain line in the place of its first row,
at `--text-small` in the secondary ink, saying what would be there and how
to add one (`EmptyLine`): not a row named なし, and not the empty state's
glyph and title, which are for a whole surface.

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
  the Sidebar's row and under the composer they type in.
  The shapes are the vocabulary's; the word belongs to what the state is
  of (`agentStatusWord`, `WORK_STATE_WORDS`, `TASK_STATE_DISPLAY_WORDS`)
  and is handed to the mark, so its name and the word beside it are one.
  The word is `--text-small` in
  `--secondary`, and in the state's colour for asking, direct talk, failed
  and neglected where the ground is the page's (a card, a float). The status
  bar is the stated exception: there the word stays in the two inks and
  the tone is the icon's alone, because a status colour as text falls
  under 4.5:1 on the chrome's wash.
  The Sidebar and the tab strip show the mark alone; the word is in the
  tooltip.
- **A flag** is a fact beside a state, never a state: a pill 16
  high, padded 6, `--text-caption`, quiet on `--wash`. A node of the
  Orchestrator's plan is queued (キュー待ち), or what failed is tried again
  (再試行 15:00); a subagent's model; what became of a file in a diff. A
  fact that is a warning or a danger would stand on the severity's wash in
  its colour; a file added or deleted is neither, and only its word takes
  the colour its lines have.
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
- There is no label and value list here (Facts are a question's): what a
  surface says about a thing is said by place chips, item links and words.

### Orchestrator plan

**The plan is a graph.** Dependencies are a graph and not a tree, and the graph is
what shows at a glance what is worked on now, what waits behind it and
what each task waits on. The layout (`planGraph.ts`: the first column is
what can be worked on now, each other node in the column of its longest
path, 260 by 60, 14 between rows, 48 between columns), a node's three lines
and the edges are its layout's:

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
  are the number, other Agents' marks, the state and its flags;
  the title; the main Agent (or a gate's owner, or its check line: when it
  was last checked and when it will be next, for a gate DevHub cannot
  check itself). The state is the status primitive (its mark and its
  word); the flags are queued and the next try; an Agent is its status mark and name at
  `--text-caption`. A card has one spinner: while its state turns (処理中,
  a member at work), an Agent at work is that same fact and stands by its
  glyph.
- **A node's edge says one thing**: a task that asks the person has a
  3px `--selection-focused` ring round a `--line-strong` hairline (the
  accent edge is the focus's alone); an unread one a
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
  run; the edge and the ring stay.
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
the strong wash (a touch has no hover). Inside a pane at `pointer: coarse`,
`--row-height` is `--touch-target`, and so every list's row is; a button of
words is that tall; an icon button, and the composer's controls, keep their
drawn size inside a target that size, and icons in a row stand a target
apart (`web/web.css`). So a control that is drawn only under
the pointer says what it is at `pointer: coarse`: drawn, or not there; never
unseen and pressable (`shell/styles/touchReveal.test.ts`).

The page is the screen less what the device keeps for itself: it is padded
by the safe areas on every side and is as tall as the visible screen
(`100dvh`), so nothing is under a notch, the home bar or the keyboard. A
long press is 500ms within 10px (`web/longPress.ts`); a finger that moves
further is scrolling.

**The bar says when its pane is not current** (`web/OutOfTouch.tsx`): while
the page is out of touch with DevHub, the bar's second line is the wait
beside other words (section 12) with the time of what is on screen, in place
of what the pane is of. What is under it is drawn as it was: it can still be
read. Why, and what the person can do, is a notice; every notice of the
page's, a failure's too, is in the one stack under the bar.

**The status bar is a sheet** on the phone's page (`docs/web-ui.md`, "The
status sheet"). Its handle at the pane's foot is a grip on `--chrome`; a set
of choices is the segmented control at `--touch-target`, a switch is lit
when on, and what a tooltip says stands under its row in `--secondary`.

### An extension's page

Section 10. A status item an extension's server contributes is the one
status item, among the Editor's. An extension's page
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
  out (`split`, `model/layoutTree.ts`), with one exception: a split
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
- **A narrow window.** Heights, insets and type never change. The Sidebar is
  never hidden: folded, it is the rail, which is what leaves a narrow window
  to its panes, and under the pointer the rail grows over them as a float.
  Lit controls lose their words; tabs shrink and overflow; a conversation's
  column takes the pane's width less the gutters.
- **A narrow pane.** Every page is whole at 240 wide, the least a split
  leaves (a small window can squeeze a pane further, and there a page may be
  cut): no control lies past the pane's edge and none is cut by it. In a
  row of controls what fills the row gives way first, down to its least (a
  field's text 80); then the words a glyph or a ground beside them says
  already; then the lesser buttons, one at a time in the row's fixed order,
  each into the menu the row already has, disabled there when it would be
  disabled here. What answers, takes over, stops or sends never leaves.
  Which of them has left is measured, not a width written down
  (`shell/components/useDropped.ts`, the status bar's too). Rows of answers
  and of small controls wrap instead, and a name too long for its row is cut
  with the one ellipsis inside the row's padding. A panel over a page is
  closed by pressing the page beside it; where it leaves none to press (the
  plan's details in a narrow pane) it has a close of its own at its top
  corner, which stays there while it scrolls.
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

A rule here that a test can hold has one. `shell/styles/designLanguage.test.ts` holds the vocabulary (no
literal colour, size, spacing, radius or duration in a migrated sheet; every
custom property read is declared; AA for the text tokens; no more tokens than
`TOKEN_BOUND`), and the grammar:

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

Beside it, one file a rule (`shell/styles/`, and `shell/window/floats.test.ts`):

| Guard                                               | Holds                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| `focusRing.test.ts`                                 | The focus mark is the control's own edge, 2px inward, on every page.     |
| `radiusNesting.test.ts`                             | The corners of the main surfaces nest (Shape).                           |
| `motionRules.test.ts`                               | Only transform and opacity move; reduced motion is said once.            |
| `zIndex.test.ts`, `floats.test.ts`                  | What is over what is the one order; a float has its tier from the layer. |
| `cursor.test.ts`                                    | The pointer (The hand).                                                  |
| `scrollbars.test.ts`                                | The one scrollbar, and its room kept.                                    |
| `lineHeight.test.ts`, `textSpacing.test.ts`         | Japanese and Latin on one line.                                          |
| `linkLabel.test.ts`                                 | A link's underline marks its label alone.                                |
| `controls.test.ts`                                  | What is pressed or typed into is a primitive, or is counted.             |
| `touchReveal.test.ts`                               | Nothing is unseen and pressable on a touch screen.                       |
| `tokenLedger.test.ts`                               | A token declared is read, and a token named here is declared.            |
| `opacity.test.ts`                                   | An opacity is whole, nothing, or one of the two that mean out of play.   |
| `press.test.ts`                                     | A press changes a ground at once and moves nothing.                      |
| `mixStrength.test.ts`                               | A colour is mixed at a named strength, or is counted.                    |
| `italic.test.ts`                                    | No sheet slants text.                                                    |
| `windowBackground.test.ts`, `dividerLayout.test.ts` | The window's ground and the empty gap.                                   |

### What it guards

Every family is on the tokens and in the guard's `MIGRATED` list (the
Editor; the shell's pickers, sheets, dialogs, notices, Sidebar, title bar,
tooltips and strip; the Agent conversation and the Orchestrator; Settings;
the terminal's chrome, the Task Manager, the token manager, the pane page,
the phone's page and extension pages). The list only grows.

## 10. Extension pages

An extension draws its page with this language, by DevHub's own primitives:
a stylesheet of them (`/.devhub/parts.css`, each `.mac-<name>` as
`dh-<name>`, each token as `--dh-<name>`) and a script of what a sheet cannot
say (`/.devhub/parts.js`: the keys of a role, menus, the marks and states
DevHub's components draw, the splitter, the motion of what comes and goes).
What a page writes is `docs/extensions.md`, "The UI parts"; the picture is
the page of `packages/extension-api/examples/parts/`, which shows every part.

- **One source.** Both files are made from what DevHub draws itself with
  (`scripts/build-frame-parts.mjs`): a primitive changed here is changed in
  every extension. A name is public by being listed (`frameParts/names.ts`),
  and is then a contract: it is not taken away or given another meaning
  within a version of the extension API. **Values are not part of it**: a
  page writes `var(--dh-accent)`, never the colour it holds today.
- **Not public**: the frame around the page (the bars, the Sidebar, the
  notices, the tooltip). A page stands on a pane's card and never draws the
  frame.
- What DevHub has no primitive for (a chart, a canvas, a diagram) stays the
  extension's own, drawn with its own library in the tokens' colours, type
  and spacing. DevHub does not grow a component for it (CLAUDE.md;
  `docs/decisions/editor-extensions.md`, decisions 26 and 27).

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
- **Placed by layout, moved by motion.** `translate`, `scale`, `rotate`
  and `transform` are motion's. A thing has its place from layout (an
  inset, a margin, the grid's or the flex's alignment), never from a
  translate: an arrival or a leaving that sets the same property would
  undo the place, and the thing would fly from where it stood.
- **What arrives by a motion leaves by one.** Both or neither. A thing
  drawn by a condition alone has no leaving, and is cut away beside
  things that fade; it is held by the one part that lets a thing linger
  for its leaving (`motion.tsx` `Lingers`).
- **One thing arrives one way, and one cause moves a thing once.** The
  first of a kind and the next arrive alike. What will be known in a
  moment (a name, a count) keeps its room until then, so nothing moves
  for it and moves back; and what stands beside a thing that glides is
  part of the same glide, not at its end place already.
- **A glide follows a change whichever way it goes.** If a list glides
  when its end moves down it glides when it moves up, and a row glides to
  its place whatever put it there (a drop, a group opening, a sort).
- **Two clocks, and no third.** What a control, a row or a float does
  takes the tokens' times and curves. What the layout does (panes, and a
  transcript following) takes the pane clock: 167, with 250 for a zoom and
  83 for a key's step, on one curve that starts at speed, because a pane
  is large and under the hand and an ease that starts slowly reads as lag
  (`docs/pane-motion.md`). A loop has a period, not a duration. Nothing
  has a time of its own:

  | Name                       | Curve and time                     | For                                                                                                        |
  | -------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
  | `--motion-instant`         | `linear`                           | A response that follows a level as it moves.                                                               |
  | `--motion-fast`            | `--ease-standard`                  | A look turning into another in place: colour, edge, opacity.                                               |
  | `--motion-base`            | `--ease-enter`                     | Something arriving.                                                                                        |
  | `--motion-slow`            | `--ease-enter` / `--ease-standard` | A larger arrival; a disclosure.                                                                            |
  | `--motion-slower`          | `--ease-pop`                       | A small control popping in.                                                                                |
  | `--motion-exit`            | `--ease-exit`                      | Something leaving.                                                                                         |
  | glide                      | `--motion-slow`, `--ease-standard` | A change of place (FLIP), `translate()` only.                                                              |
  | pane                       | 167ms; zoom 250; a key's step 83   | Panes, WinUI's point to point `cubic-bezier(0.55, 0.55, 0, 1)`.                                            |
  | follow (`FOLLOW_GLIDE_MS`) | the pane's                         | A transcript following what arrived.                                                                       |
  | done (`COPIED_SHOWN_MS`)   | no curve                           | How long "copied" is said, wherever it is: a check on a button, a tooltip\'s line, a notice. Not a motion. |

  A number in script is its token, read as the motion begins (`motionMs`,
  `shell/motion.tsx`), never its value written again: what keeps an element
  drawn while it leaves waits exactly as long as the stylesheet fades it.

  An arrival rises `--motion-rise`, grows from `--motion-scale-in`
  (a float from `--motion-scale-popover`, with half a rise)
  and fades in. A leaving fades with half a rise, in place.

- **Reduced motion.** Nothing travels and nothing scales: an arrival and a
  leaving are their fade alone (the distance and scale tokens are zero);
  a glide, a pane motion and a follow do not run (the layout is simply
  there); a loop (the spinner, the ripple) stands still in its resting
  look. A look turning into another in place (colour, edge, opacity at
  `--motion-fast`) still turns, because it moves nothing. Each row says
  what it becomes. All of it is said once, by the tokens
  (`docs/motion.md`, rule 6): what travels carries `--motion-travel`.
- **What never animates**: a terminal's cells and a web page's content
  (they are not DevHub's to move), typed text and the caret, anything
  under the pointer while it is dragged, a theme change (the new colours
  land in one frame). These are stated here so that they are not taken
  for cuts to fix.

### Every change

"Has" names where the app does it. RM is what it becomes under reduced motion.

**Panes**

| Change                                         | What moves, from where to where                                                                                                                                             | Time, curve                             | RM               | Today                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Focus goes to another pane                     | The edge of the card that loses it turns from `--focus-ring` to nothing while the edge of the one that gains it turns to `--focus-ring`; both at once, in place             | `--motion-fast`, `--ease-standard`      | Stays (a colour) | Has (`shell/window/paneGlide.ts`, the edge box)                                                                                                                                                                                                                                                                    |
| A tab's broadcast turns on or off              | The edge of every other receiving terminal's card turns to `--severity-warning` (or back) in place, all at once; the mark fades in at the handle and on the tab             | `--motion-fast`, `--ease-standard`      | Stays (a colour) | Has (`pane/panePage.css`, the edge and the mark)                                                                                                                                                                                                                                                                   |
| Split                                          | The split pane's far edge travels to the new boundary; the new pane is uncovered in place                                                                                   | pane, 167                               | At once          | Has (`shell/window/paneMotion.ts`, played by `window/paneGlide.ts`)                                                                                                                                                                                                                                                |
| Close                                          | The neighbours grow over the closed pane's last picture                                                                                                                     | pane, 167                               | At once          | Has (`paneMotion.ts`, `paneGlide.ts`)                                                                                                                                                                                                                                                                              |
| Move, swap, rotate, equalize                   | Every edge that moved, on one clock; a pane that changes place travels from its old rectangle to its new one                                                                | pane, 167                               | At once          | Has (`paneMotion.ts`, `paneGlide.ts`; rotate is a swap of all)                                                                                                                                                                                                                                                     |
| Resize by key, one step                        | The edges that moved                                                                                                                                                        | pane, 83; a held key 0                  | At once          | Has (`paneMotion.ts`, `paneScene.ts` for a held key)                                                                                                                                                                                                                                                               |
| Resize by drag                                 | Nothing: each position is drawn under the pointer                                                                                                                           | 0                                       | Same             | Has                                                                                                                                                                                                                                                                                                                |
| Zoom, unzoom                                   | The zoomed card grows from its rectangle to the body; the others slide 30% of its travel away and fade under it. Back the same way                                          | pane, 250                               | At once          | Has (`paneMotion.ts`, `paneGlide.ts`)                                                                                                                                                                                                                                                                              |
| Glance: a page arrives over a pane             | The arriving page fades in over the page beneath, rising `--motion-rise` and growing from `--motion-scale-in`, inside the card (the card does not move)                     | `--motion-base`, `--ease-enter`         | Fade only        | Has (`paneGlide.ts`, `motion.tsx` `arrive`)                                                                                                                                                                                                                                                                        |
| Glance: the page leaves                        | It fades, half a rise down, showing the page beneath, which did not move                                                                                                    | `--motion-exit`, `--ease-exit`          | Fade only        | Has (`window/ShellDocument.tsx`: the region stays for its leaving). Two exceptions, each gone at once: a browser's page (its picture is a native view) and an Editor's page (the Editor draws every window on its one surface, which stops drawing a window the moment it closes; its region still lingers, empty) |
| Glance: the page is detached beside            | A split: the card's far edge travels to the new boundary and the detached page is uncovered in the new pane, while the old card shows the page beneath from the first frame | pane, 167                               | At once          | Has as the split (`paneMotion.ts`)                                                                                                                                                                                                                                                                                 |
| Bound panes moved or resized                   | The two cards and the bond between them travel as one rectangle                                                                                                             | pane, 167                               | At once          | Has as any pane's move (`paneGlide.ts`); the bond mark follows its border                                                                                                                                                                                                                                          |
| The bond mark appears, goes                    | Fades in, fades out, in the gap                                                                                                                                             | `--motion-fast` in, `--motion-exit` out | Stays            | Has (`pane/panePage.css`, the mark's opacity)                                                                                                                                                                                                                                                                      |
| The handle opens, closes                       | Its width, its ground's opacity and its elevation, the right edge fixed. The one width that moves: it lies over the card, so nothing is laid out again for it               | `--motion-fast`, `--ease-standard`      | At once          | Has (`pane/panePage.css`, the handle's width)                                                                                                                                                                                                                                                                      |
| The status bar's page changes                  | The old page's items fade out as the new page's fade in, in place; nothing travels. The new items take a press from the first frame                                         | `--motion-fast`                         | At once          | Has (`statusBar/StatusBar.tsx`, `statusBar.css` `.status-bar-items`)                                                                                                                                                                                                                                               |
| A count in the status bar changes              | The old number fades out and the new fades in, in the same box (tabular figures; the box takes its new width at once)                                                       | `--motion-fast`                         | Stays            | Has (`motion.tsx` `Count`)                                                                                                                                                                                                                                                                                         |
| A pane is dragged                              | The words beside the pointer appear by a fade and then follow it with no motion; the card left behind dims                                                                  | `--motion-fast` for the fade            | Stays            | Has: the words (`pageDrops/pageDrops.css`, `.drag-words`) and the dim (`pane/panePage.css`, `.pane-dim`)                                                                                                                                                                                                           |
| The drop preview moves to another half or pane | The preview at the old place fades out as the one at the new place fades in                                                                                                 | `--motion-fast`                         | Stays            | Has (`pageDrops/pageDrops.css`, `.drop-mark[data-leaving]`; `dragPicture.ts` keeps the old mark for its leaving)                                                                                                                                                                                                   |
| The pane is dropped                            | It travels from the words beside the pointer to its place; the others as in "move"                                                                                          | pane, 167                               | At once          | Has (`window/paneDropOrigin.ts`, which `paneGlide.ts` takes)                                                                                                                                                                                                                                                       |

**Tabs**

| Change                           | What moves                                                                                                           | Time, curve                                | RM                      | Today                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------ |
| A tab opens                      | The new tab arrives in its place (fade, from `--motion-scale-in`); the tabs after it glide from where they were      | `--motion-base`, `--ease-enter`; glide 240 | Fade; no glide          | Has (`components/tabStrip/TabStrip.tsx`, `glide.ts` with a scale arrival)                  |
| A tab closes                     | It fades in place; the tabs after it glide over its place                                                            | `--motion-exit`; glide 240                 | Fade; no glide          | Has (`TabStrip.tsx`, `motion.tsx` `useLingering`)                                          |
| The current tab changes          | The old tab's ground fades out as the new one's fades in; the body's panes are drawn at once                         | `--motion-fast`                            | Stays                   | Has (`styles/shell.css`, the ground's transition)                                          |
| A tab is reordered               | The dragged tab follows the pointer; the others glide to make room; dropped, it glides from the pointer to its place | glide 240                                  | No glide                | Has for the Sidebar's rows (`styles/reorder.css`, `glide.ts`); the tabs glide (`glide.ts`) |
| A tab group folds                | Its tabs fade; the chip stays; what is after it glides left                                                          | `--motion-exit`; glide 240                 | Fade; no glide          | Has as the tabs' glide and leaving (`TabStrip.tsx`); not seen on screen                    |
| A tab group unfolds              | What is after it glides right, then its tabs arrive                                                                  | glide 240, then `--motion-base`            | Fade; no glide          | Has as the tabs' glide and arrival (`TabStrip.tsx`); not seen on screen                    |
| A key has nothing to do here     | The pane's edge is lit and nudges                                                                                    | 480ms in all (`--motion-fast` × 4)         | The edge only           | Has (`shell/pane/panePage.css`, `pane-refused`)                                            |
| A key is refused in a locked tab | The lock's ground and a nudge                                                                                        | 480ms in all (`--motion-fast` × 4)         | The ground and ink only | Has (`components/tabStrip/tabStrip.css`, `devhub-tab-lock-*`)                              |

**Floats**

| Change                                                                             | What moves                                                                                                           | Time, curve                                                  | RM        | Today                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A picker, the palette, a menu DevHub draws, a popover (the plan's details) arrives | Fades in from `--motion-scale-popover`, half a rise, from the side it hangs from                                     | `--motion-base`, `--ease-enter`                              | Fade only | Has (`styles/macos.css` `picker-popover-in`)                                                                                                                                                                                                                       |
| The same leaves                                                                    | Fades in place, half a rise                                                                                          | `--motion-exit`, `--ease-exit`                               | Fade only | Has for what the window's modal layer holds (`ShellDocument.tsx` `ModalSlot`; `macos.css` `.modal-slot[data-leaving]`) and for the plan's popover and a tooltip (`motion.tsx` `Lingers`). A dialog of the Settings page, which has no modal layer, is gone at once |
| The picker's preview changes with the current row                                  | The old preview fades out as the new fades in; none while keys arrive faster than the fade                           | `--motion-fast`                                              | Stays     | Has (`components/shell/PickerPreview.tsx`, `macos.css` `.picker-preview`)                                                                                                                                                                                          |
| A tooltip                                                                          | Fades in after its delay and out when the pointer leaves; one that follows another within 300ms appears with no fade | `--motion-fast` in, `--motion-exit` out                      | Stays     | Has (`tooltip/TooltipApp.tsx`, `tooltipPage.css` `tooltip-in`)                                                                                                                                                                                                     |
| A dialog arrives                                                                   | The scrim fades in; the panel arrives as a float                                                                     | scrim `--motion-fast`; panel `--motion-base`, `--ease-enter` | Fade only | Has (`macos.css` `.mac-dialog`, `.mac-dialog-scrim`)                                                                                                                                                                                                               |
| A dialog leaves                                                                    | The panel leaves as a float; the scrim fades with it                                                                 | `--motion-exit`                                              | Fade only | Has (`macos.css` `.modal-slot[data-leaving]`)                                                                                                                                                                                                                      |

**Notices**

| Change                                              | What moves                                                                                                                                                                                                                                | Time, curve                                              | RM            | Today                                                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------- | ---------------------------------------------------------------------- |
| A notice arrives                                    | Fades in, rising `--motion-rise`, from `--motion-scale-in`, at the stack's end                                                                                                                                                            | `--motion-base`, `--ease-enter`                          | Fade only     | Has (`styles/toast.css` `mac-arrive`)                                  |
| A notice is said again while it is up               | It lifts a rise, dimmed, and comes back, once                                                                                                                                                                                             | `--motion-base`, `--ease-standard`                       | Dims only     | Has (`motion.tsx` `nudge`)                                             |
| A notice leaves, by its time or by its close button | Fades with half a rise, in place. The same motion for both: how it left is not said by motion                                                                                                                                             | `--motion-exit`, `--ease-exit`                           | Fade only     | Has (`toasts/ToastStack.tsx`, `motion.tsx` `useLingering`, `useLeave`) |
| The stack closes up after one leaves                | The notices after it glide into its place, starting when it has gone                                                                                                                                                                      | glide 240                                                | No glide      | Has (`ToastStack.tsx`, `glide.ts`)                                     |
| The bell's count changes                            | The number fades to the new one; from none to one the badge pops in; to none it fades                                                                                                                                                     | `--motion-fast`; the pop `--motion-slower`, `--ease-pop` | Stays; no pop | Has (`motion.tsx` `Count`; `shell.css`, the badge's pop)               |
| An error and an info                                | The same arrival. Severity is the icon and the colour, never a different or stronger motion (no shake, no pulse). They do not differ in staying either: each leaves by its time; only a notice bound to a condition stays, while it holds |                                                          |               | Has (one arrival for every level, `toast.css`)                         |

**Rows and lists**

| Change                                   | What moves                                                                                                                    | Time, curve                                              | RM             | Today                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------- | ------------------------------------------------------------------ |
| The selection moves                      | The new row has its ground in the first frame (input never waits); the old row's ground fades out                             | `--motion-fast` for the old row                          | Stays          | Has (`styles/shell.css`, the ground's transition)                  |
| A row is added (the Sidebar)             | The row arrives; the rows after it glide down                                                                                 | `--motion-base`, `--ease-enter`; glide 240               | Fade; no glide | Has (`glide.ts`)                                                   |
| A row is removed (the Sidebar)           | It fades and collapses to nothing; the rows after it follow                                                                   | `--motion-exit`, `--ease-exit`                           | Fade; at once  | Has (`shell.css` `row-exit`)                                       |
| A node appears in the plan               | Arrives in its place                                                                                                          | `--motion-base`, `--ease-enter`                          | Fade only      | Has (`macos.css` `mac-arrive`; `motion.tsx` `LingeringList`)       |
| A node leaves the plan                   | Fades in place                                                                                                                | `--motion-exit`                                          | Fade only      | Has (`motion.tsx` `LingeringList`)                                 |
| Nodes change place when the plan changes | Each glides from where it was seen to its new place, one clock                                                                | glide 240                                                | At once        | Has (`agents/PlanGraphView.tsx`, `glide.ts`)                       |
| The plan's lines after such a change     | The drawing of the old lines fades out and the new one fades in over the glide (a line is in an SVG and is never transformed) | `--motion-slow`, `--ease-standard`                       | At once        | Has (`orchestrator.css` `.orchestrator-graph-lines`)               |
| A status mark changes state              | The old mark fades out and the new fades in, in the same box; to done, the check pops in                                      | `--motion-fast`; the pop `--motion-slower`, `--ease-pop` | Stays; no pop  | Has (`components/StatusMark.tsx`, `macos.css` `.mac-status-marks`) |
| A flag appears, goes                     | Arrives in its place; fades                                                                                                   | `--motion-base` in, `--motion-exit` out                  | Fade only      | Has (`macos.css` `.mac-flag`; `LingeringList`)                     |
| A node that asks                         | The ripple, without end                                                                                                       | 2400ms, `--ease-standard`                                | Does not run   | Has (`orchestrator.css` `orchestrator-node-ripple`)                |

**Controls**

| Change                              | What moves                                                                         | Time, curve     | RM                                   | Today                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------- | --------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Hover                               | The ground                                                                         | `--motion-fast` | Stays                                | Has (`macos.css`, `shell.css`)                                                                                               |
| Press                               | The ground (a button: its fill's strength). Nothing scales                         | `--motion-fast` | Stays                                | Has (`macos.css`)                                                                                                            |
| A switch                            | The thumb travels; the track's colour turns                                        | `--motion-fast` | The colour turns; the thumb is there | Has (`macos.css`)                                                                                                            |
| A field takes or loses the caret    | Its edge turns to and from `--focus-ring`                                          | `--motion-fast` | Stays                                | Has (`docs/motion.md`, "What may animate")                                                                                   |
| A button turns disabled, or primary | Its fill and its ink turn together, in place: the new ink is never on the old fill | `--motion-fast` | Stays                                | Has (`styles/buttons.css` `.mac-button`)                                                                                     |
| A button becomes busy, and done     | Its glyph fades to the spinner and back; the button's width does not change        | `--motion-fast` | Stays; the spinner stands still      | Has (`components/BusyGlyph.tsx`, `macos.css` `.mac-button-glyph`). A request card is busy as a whole and marks no one button |

**Conversation**

| Change                       | What moves                                                                             | Time, curve                                 | RM              | Today                                                            |
| ---------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------- | --------------- | ---------------------------------------------------------------- |
| A message arrives            | It rises in at the transcript's end; the transcript follows it                         | `--motion-slow`, `--ease-enter`; follow 167 | Fade; no follow | Has (`arriving.css` `mac-arrive`, `conversation/followGlide.ts`) |
| A tool row opens, closes     | Its own block grows from the row (what is under the click moves, nothing above it)     | `--motion-slow`, `--ease-standard`          | At once         | Has (the disclosure, `docs/motion.md` rule 4's exception)        |
| The composer grows by a line | The composer takes its new height at once (it is typing); the transcript above follows | follow 167                                  | At once         | Has for the follow (`followGlide.ts`)                            |

## 12. Response

What DevHub does while something takes time, so that a press is never met
with nothing and a wait is never taken for a result. Motion (section 11) says
how a change looks; this says when it comes, and what stands until then.

1. **An act is drawn before it is done.** What section 11 says of the layout
   ("The motion begins on the frame after the input") holds for every act: a
   message sent, an Agent or a Workspace asked for, a stop, a setting chosen.
   The next frame shows what was asked for, from what the page already holds;
   no other process, machine or disk is waited for first. The answer confirms
   it with no further change, or takes it back in place, with the reason and
   the way on. A control shows the value its source says is current, so what
   was asked of it is Busy (section 5), never drawn as already so. Nothing
   the person wrote is lost, and what they type meanwhile belongs to the
   next act.
2. **There is one wait**, the same on every surface: "The wait", below.
3. **What is on screen is current, or says it is not.** What was drawn for
   one thing never stands in another's place: a row's preview is that row's,
   or the wait. What is kept while its new reading comes is still true of the
   thing it names. When a source stops answering, everything drawn from it
   says so where it stands; a notice elsewhere is not enough.
4. **What is looked at is made first.** Work for something long starts with
   what is on screen and goes outward, a slice between frames at a time; what
   is hidden waits until it is shown. The first picture costs one screen,
   whatever the length, and is the current one.
5. **One act is one trip, and a byte is sent once.** What an act needs from
   another machine is asked in one command, and what the other side already
   holds is not sent again.
6. **Only the person moves the place they are reading**, as only they move
   the keyboard (section 5, "Nothing takes the keyboard by appearing"). What
   arrives follows the end for someone at the end, and moves nothing for
   anyone else.

Each is tested with the other side held silent: the screen must have
changed, or must say what it waits for.

### The wait

Something is being read, listed, started or reached. It is drawn by one
component (`Waiting`, `shell/components/shell/SurfaceState.tsx`), in the
middle of the area its content will fill or, beside other words, as a line.

- **Under `--wait-after` nothing is drawn.** What was there stays,
  and is not dimmed; an area with nothing yet is its ground. A wait that
  shows itself at once is a flash, because most are over in a few frames.
  There is one threshold: no surface has a delay of its own, but for
  DevHub's own start (below). Where the words
  take the place of others in a line, those stay until then
  (`mac-wait-instead`).
- **Then it names what is waited for**, where the content will be, beside
  the spinner: 「main.ts を読み込み中…」. Never a spinner alone, and never
  "loading" with nothing said of what.
- **It never looks like a result.** Not an empty file, an empty folder, a
  count of 0, 「ありません」, a control left out, or the last thing shown. An
  area whose content has not come is its ground, without the marks its
  content would have (line numbers, a caret), from the first frame.
- **Where the document has nothing at all to show, it is said at once**
  (`atOnce`): a window's first reading. A pane, a page, a
  sheet's column or a row is not that. Its card, its header and its
  neighbours stand, so it holds back like the rest.
- **DevHub's start is its mark, then its words.** The window appears in
  the theme's ground with DevHub's mark fading in at its centre, the mark's
  core breathing, and says 「DevHub を起動中…」 under it once that has lasted
  three times `--wait-after` (about 1 s), so an ordinary start flashes no
  words. No outline of the workbench is drawn: it would look like a result.
  Mark and words are in `index.html` and its first sheet
  (`shell/styles/start.css`), not a `Waiting`: they are there before the
  page is.
- **It ends**, with the content or with the reason it did not come, said in
  the same place (`Failure`), with 再試行 wherever another reading may go
  otherwise. Pressed, it waits again as at first.
- **There is always a way out.** A wait keeps nobody: what leaves its place
  (`:q`, another buffer, pane or row, Escape, DevHub's own commands) works
  at once while it lasts, and what was typed at what did not come goes with
  it. And every wait has a limit, or a way to cancel it, or the reason it
  needs neither, in "How each wait ends" below.
- **It is one wait wherever it is drawn.** Moved as something of it comes (a
  picker's, from the empty list to beside the count), it does not start
  again (`since`).

**A control that was pressed** is not a wait: it is Busy (section 5) from the
next frame, by rule 1.

| What is waited for                     | Until `--wait-after`                                                | After                                                                               |
| -------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A file, in an Editor window            | The window's ground. Text and commands on it are held for the file. | The wait, naming the file.                                                          |
| Whether to read a very large file      | The window's ground.                                                | The same: the question says it, and nothing is read until its answer.               |
| The Markdown preview of that file      | The page's ground.                                                  | The same.                                                                           |
| A folder opened in the file tree       | The folder open, its glyph as it is.                                | The wait as a line at the row's end.                                                |
| The tree's root                        | The tree's header over its ground.                                  | The wait, naming the folder.                                                        |
| A folder or a list read again          | The last listing.                                                   | The last listing: it is still that folder's.                                        |
| A picker's rows                        | The field over an empty list, with no count.                        | The wait in the rows' place; beside the count once some are there.                  |
| The row a picker is on, in its preview | The column's ground; never the row before.                          | The wait, naming the file or the session.                                           |
| The Settings window                    | Said at once: the window has nothing else to show.                  | The same.                                                                           |
| A group of a Settings page             | The group's heading.                                                | The wait as a line in the group.                                                    |
| A conversation's past                  | The pane's ground, or as much as is there.                          | The wait, in its middle, then as a line at the end of what is there.                |
| A part of a conversation scrolled to   | The transcript's ground, at its length.                             | The wait, in the middle of the view.                                                |
| A Workspace being opened               | Its row and its ground.                                             | The wait, naming it or its worktree, or what holds it up. The row says it too.      |
| An Agent, by the composer's field      | What the empty field always says.                                   | The field's own words name the Agent, and say what is sent is held (`useWaitSaid`). |
| An Agent's profiles, in the composer   | The other settings, where they stay.                                | The wait as a line after them.                                                      |
| An Agent's MCP servers                 | The panel, its list empty.                                          | The wait in the list's place.                                                       |
| An MCP server the CLI is connecting to | Its row, in the working state.                                      | The same row; the wait as a line in its detail, naming it.                          |
| A terminal, first or attached again    | The empty card, or the picture it had.                              | The wait, over it.                                                                  |
| A machine that does not answer         | What is drawn from it, as it is.                                    | The wait as a line, over the pane and in the row, with its time.                    |
| An Agent that starts                   | Its pane's ground, its composer open.                               | The wait, naming the Agent, or its machine while it connects.                       |
| A command waiting for a server         | Nothing.                                                            | The status bar's Busy item, naming it (`waitingFor`).                               |
| A `devhub` command, as DevHub starts   | Said at once: the command has nothing else to show.                 | The same.                                                                           |
| The phone's page                       | Said at once: the page has nothing else to show.                    | The same.                                                                           |
| The Orchestrator board, on the phone   | The pane's bar over its ground.                                     | The wait, naming the board.                                                         |
| DevHub, while the phone is behind      | The bar, with what the pane is of.                                  | The wait as a line in its place, with the time of what is shown.                    |
| A question asked on the desktop        | Nothing.                                                            | The phone's notice that it is asked there, until it is answered.                    |

How each wait ends. A limit that is not said here is in the code named; a
machine that stops answering is said over what it draws ("Out of date").

| What is waited for                                                      | Its limit                                                                                                                                                                                 | The way out meanwhile                                                           |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A file, its Markdown preview, a picker's preview of it                  | On every machine, this one included, 60 s to begin, then two minutes or 128 KiB/s (`wholeFile.ts`).                                                                                       | Every command apart from the text; another row.                                 |
| A file being saved                                                      | On every machine, two minutes or 128 KiB/s; then it says the file is as it was or saved whole, and to save again.                                                                         | Everything: the buffer stays modified until it is saved.                        |
| Whether to read a very large file                                       | None: it is the person's to answer.                                                                                                                                                       | 開かない, or leaving the file.                                                  |
| A folder of the file tree, its root                                     | On every machine, this one included, `PROBE_TIMEOUT_MS`.                                                                                                                                  | Closing the folder, every other key of the tree.                                |
| A picker's rows                                                         | None: it can go on for as long as it is wanted.                                                                                                                                           | Escape, which stops the search. A row there already is chosen without the rest. |
| The Settings window and its groups, the Task Manager, the Token Manager | None: DevHub answers from what it has on this machine. Another machine's folders have 20 s.                                                                                               | Another group or page, closing the window.                                      |
| A group's page, an extension's status page                              | None: DevHub draws it from what it holds.                                                                                                                                                 | Another page, closing it.                                                       |
| An extension's page                                                     | 30 minutes, since its start can wait for the person's approval. A UI host that is down is said at once.                                                                                   | Another page, closing it.                                                       |
| A step of a sheet (an Issue's clone, a worktree)                        | A git command's: 10 minutes over the network, 30 s on this machine (`git.ts`).                                                                                                            | Escape, one question back. It goes on, and a notice says how it ended.          |
| What a row taken in a sheet does (a clone, a new project)               | The same.                                                                                                                                                                                 | Escape, a press outside. It goes on, and a notice says how it ended.            |
| A Workspace being opened                                                | None: the person may be what its machine waits for. One nobody sees has the operation's (`operationDeadline.ts`). Its worktree is made in a git command's time.                           | Closing it; every other Workspace. An Agent can be asked for in it.             |
| An Agent, by the composer's field                                       | None here: it ends as the Agent connects or its launch fails, which its pane says.                                                                                                        | Typing goes on: what is sent is held for the Agent.                             |
| An ended Agent's conversation                                           | None: it is read from what DevHub kept.                                                                                                                                                   | Escape, the way back (「← グラフ」, 「← タスク」).                              |
| A conversation's past                                                   | On another machine `HOST_READ_TIMEOUT_MS` for each reading, asked again until `LOST_FOR_MS` (`linkLoss.ts`); on this one as a file; on a phone as a call. A failure is said, with 再試行. | The composer, which holds what is sent; every other pane.                       |
| A part of a conversation scrolled to, or jumped to                      | 5 s, or `--wait-after` for what is jumped to or opened on; then its text is drawn as it was written, and formatted when it can be (`entryChunks.tsx`).                                    | Scrolling on; everything else of the conversation.                              |
| An Agent's profiles, in the composer                                    | None: DevHub answers from what it has on this machine.                                                                                                                                    | The other settings, typing, Escape.                                             |
| An Agent's MCP servers                                                  | None: how long it takes is the CLI's. A refusal is said in the list's place, with 再試行.                                                                                                 | Escape, 閉じる.                                                                 |
| An MCP server the CLI is connecting to                                  | DevHub asks the CLI again for `FOLLOW_AFTER_MS`, then says how it stood last, with もう一度確認.                                                                                          | Another server, 無効にする where the CLI has it, Escape.                        |
| A terminal                                                              | None: it ends as its host answers or ends.                                                                                                                                                | Every pane command; its program goes on.                                        |
| A command waiting for a server                                          | `DEADLINE_MS`: longer for an edit of the whole.                                                                                                                                           | `CTRL-C`.                                                                       |
| A Workspace being closed                                                | Each step's own (`CLOSE_STEP_TIMEOUT_MS`); the one that stopped is said in its place.                                                                                                     | Every other Workspace.                                                          |
| DevHub starting                                                         | None: a start that fails says so in a dialog and quits.                                                                                                                                   | Quitting.                                                                       |
| A `devhub` command, an Agent's too, as DevHub starts                    | `START_LIMIT_MS`. A start that fails refuses it with that failure, one that is quit with that. Nothing it asked for was done, and it says so.                                             | `CTRL-C`, which takes the request back.                                         |
| A file from Finder, a `devhub:` link, as DevHub starts                  | None of its own: it is opened once DevHub has started.                                                                                                                                    | Quitting.                                                                       |
| The phone's page                                                        | `START_TIMEOUT_MS` for each thing asked before DevHub answers, then as "DevHub, while the phone is behind". What was not read is said in its place, with 再試行.                          | Closing the page; once DevHub answers, 今すぐ再接続.                            |
| The Orchestrator board, on the phone                                    | A call's: 15 s, asked again; the third silence is said in a notice, with やめる and 再試行 (`calls.ts`). A refusal, or やめる, is said in its place, with 再試行.                         | 「戻る」, every other pane.                                                     |
| DevHub, while the phone is behind                                       | None: the page tries for as long as it is looked at. Each try has 15 s, the next comes at most 15 s later, and after 8 s the bar's wait has a notice with the reason (`link.ts`).         | What is drawn stays, to read and to type in; 今すぐ再接続.                      |
| A question asked on the desktop                                         | None: it is the person's to answer, there.                                                                                                                                                | Everything else on the phone; OK puts the notice away.                          |

## 13. The hand

What the pointer and the keys meet that is neither a look nor a motion.

### The pointer

One rule each, held by `cursor.test.ts`: the hand over a link and nothing
else; the arrow over every control, also inside text that can be selected;
the I-beam over text that can be selected; the resize cursor on the one
resize handle; the open and the closed hand on what is dragged by a grip.
A cursor never says a state (busy, forbidden): the control does.

**A press leaves the keys where they are**, unless what is pressed is
typed into. A row, a tab, a button or a status item pressed does what it
does and the keys stay with the pane or the field that had them (or go
where the press sends them, once): nothing lights as "the keys are here"
for the moment between.

**What answers a held key waits for the hold.** A hint shown while a key
is down (the digits of a chord's targets) appears only when the person
has waited, so a chord typed at speed changes nothing on the way.

### What can be selected

Text the person may want to take is selectable: a conversation, a notice's
words, output, a path. A control's face, a label that
names a control and the frame are not, so a drag across them selects
nothing and a double press does not paint them.

### Dragging

Every drag is one grammar, whatever is dragged (a pane, a tab, a Sidebar
row, a node's priority, a file).

- It begins after the pointer has moved the threshold (`isDrag`) with the button down (in
  `model/hand.ts`: one value for every drag). Until
  then it is a press.
- What is dragged stays where it was, in the Dragged state; what follows
  the pointer is its name and, in words, what letting go here does.
- Every place that takes it shows the one drop mark; a place that does not
  says why beside the pointer. Nothing else moves until the drop.
- Escape gives it up, and so does letting go where nothing takes it: all is
  as it was, with no motion.
- A list longer than its box scrolls while a row is dragged near its edge.

### Time that is not motion

A delay that waits for the person is one of five, named for what the
person did (`model/hand.ts`). A surface does not choose a length of its
own: the same patience is asked for everywhere, and it is learnt once.

| Name    | Length | What it is                                                                                                   | Why this long                                                                                                          |
| ------- | ------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| settled | 150ms  | The pointer, the arrows or the text came to rest: a row's preview, the handle from the gap, a tooltip let go | Longer than a pointer takes to cross a row or a gap on its way elsewhere; shorter than a wait that is noticed          |
| meant   | 320ms  | Staying is a choice: a tab under a dragged pane opens; a wait is said (`--wait-after`)                       | The slowest motion (`--motion-slower`): nothing answers a stay while something could still be moving under the pointer |
| held    | 500ms  | A hold, or a pause: a long press on the phone; the keys go to what came up by itself                         | Longer than the gap between two keys of somebody typing, and than a tap                                                |
| said    | 1500ms | A word that confirms stays up: a copy done, the zoom's level                                                 | Time to read one or two words, and gone before it is in the way                                                        |
| read    | 6000ms | A sentence that passes by itself stays up: why a link did not open, what opened on the desktop               | Time to look where it is and read it                                                                                   |

What a program waits for (a timeout, a debounce of writes, a poll) is not
the hand's and has the length its own reason gives it.

### Scrolling

- **Only the person scrolls** (Response, 6). The wheel moves content by
  its pixels and rests where they end; nothing snaps to a row afterwards.
- **A scrollbar is a thin thumb with no track**, wider under the pointer,
  drawn by one sheet (`scrollbars.test.ts`). A list that can grow keeps the
  thumb's room from the start, so nothing moves when it first scrolls. The
  room is the inset (`--inset`, 8; the thumb 4, and 6 under the pointer),
  and a list that keeps it takes it off its trailing padding: its rows
  stand as far from the trailing edge as from the leading one. Where the
  leading air is less than the bar (the Sidebar's 4, a list that runs edge
  to edge) the trailing side is the bar's room alone.
- **What goes on past an edge says so by being cut by it**: a row or a line
  shown in part. A region pinned over a scroller is parted from it by a
  `--line-soft` divider (a picker's input, a float's heading row; the
  Sidebar's foot while the list is under it). No shadow at the edge.
- **A scroller in a float keeps its scroll to itself**: the wheel at its
  end does not move what is behind it.

## 14. Outside the window

DevHub leaves its window only for what waits for the person, and only as
the system's own marks (`main/shell/systemNotifications.ts`,
`windowAttention.ts`).

- **DevHub makes no sound of its own**: not for a notice, an error, a
  refusal, a press or an Agent's end. The one sound is the system's, with a
  system notification, and only while the person has it on
  (`general.notify_sound`).
- **A system notification** only for what the person is not already
  looking at and would act on: an Agent's turn that ended, a question that
  reached them. Pressing it comes to the thing it is about. What is said in
  the window is not said again outside it.
- **The Dock's badge** stands while an Agent of the person's is unread, the
  selected one too: what finished behind another app is unread until they come
  back to it. Nothing bounces and nothing flashes.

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
