# Where the app differs from the design language

What `docs/design-language.md` asks and the app does not do yet, and what
no source can tell and has to be looked at on screen. A line goes when the
app is changed or the look has been taken, never by rewording it.

What a test can count is not here: `shell/styles/designLanguage.test.ts` holds
the lines, heights, states, sizes, weights and tracking, and how many tokens
there are; `shell/styles/controls.test.ts` counts what is pressed or typed into
and is no primitive yet; `shell/content.test.ts` holds that no sentence the
person reads has a command's line or an internal code in it.

Paths are under `apps/desktop/src/`.

## Differs, or is missing

- **Tokens.** `--inset-toolbar-height` is still declared
  (`shell/styles/tokens.css`) beside `--titlebar-height`, for the Task
  Manager's bar.
- **Status bar.** An Editor window registers no branch, and its problems stand
  on the left with the mode. An extension's page cannot register items of its own.
- **Browser.** Its tabs have no icon and no count for those that leave, and
  the new-tab button is in the toolbar. A web page's upper corners, under the toolbar's line, are
  rounded with its lower ones, where a ground flush to its container is
  square on its other sides: Electron's `View.setBorderRadius` rounds all
  four (`main/browser/tabViews.ts`, rule g). The toolbar's line follows
  them (`shell/pageHost/pageHost.css`). Not yet looked at on macOS.
- **Extension pages** (section 10 of the language). There is no public sheet:
  no `--dh-` variable, no `dh-` class, no version of the contract and no test
  of its names; `ui.theme()` does not answer from a public list; an unknown
  name is not reported.
- **Terminal.** No overlay thumb while scrolling. A frame says how far it
  moved (`frame.scrolled`) but neither how long the history is nor where the
  view is in it, so there is nothing to size or place a thumb by: the
  terminal's server has to say both first.
- **Picker.** No source gives a row its keys or a glyph of its kind across
  the bridge (`QuickPickRowWire`), and the foot is drawn only for a note, not
  to say what the keys do here.
- **Empty state.** "At most one button": `.mac-empty-actions` holds several
  (`shell/styles/macos.css`).

- **Sizes of their own.** An item link's glyph is 14 and the plan's pin box
  18, neither a step of the scale. A stroke is 1.2, 1.4, 1.5, 1.75 or 2
  wide by the glyph, with no rule for which. A field's edge is under 3:1
  on its ground until Increase Contrast.
- **Strengths of their own.** The opacities and the mixes a guard counts
  (`opacity.test.ts`, `mixStrength.test.ts`): each to take an ink or go.

## To be looked at

In both built-in themes, and in one made from a terminal palette with a
near-black background (the chrome is lifted to a visible step). The guard
holds the step and AA for the two inks; it does not see a state's colour used
as text.

- **Sidebar.** The foot gains a divider only when the list scrolls under it.
  The Orchestrator's work is one column under its row, with no headings, with
  two managed Workspaces.
- **Panes.** A bound pair dragged: both dim, one ghost, one drop mark. The
  handle in a locked tab holds zoom only.
- **Status bar.** It keeps the pane's items while the Sidebar, a picker, a
  dialog or the bar has the keys; a window that is not key shows them
  undimmed; a window with no pane shows none. An item's text on the wash and
  pressed, for contrast.
- **Terminal.** What is left after whole cells goes to the right and the foot,
  resized a pixel at a time.
- **Editor.** The gutter of a file with an error: numbers `--tertiary`,
  right-aligned, the current line's in `--primary`, the severity's sign before
  the number. The current line's band across the pane, rounded only at the
  card's corner. Squiggles: wavy for error and warning, three dots for a hint,
  faded `Unnecessary`, struck `Deprecated`. Hover and signature help: at most
  500 × 250. The Markdown preview's tie, and a link in it opening in its
  window. A diff's grounds and lines are the same ones.
- **Browser.** What is drawn over a page keeps to the `--over-page-*` set. A
  container's name is never a raw id and its colour does not change while it
  lives. The toolbar's last slot names the current tab's container in full.
- **Pickers.** No question says how a script would answer it. Each kind of
  preview draws: file, conversation, page, tabs, issue, text.
- **An extension's frame.** The toolbar over it ends in a `--line` hairline.
- **Motion**, and that input waits for none of it: split, close, move, swap,
  rotate, equalize, resize by key and zoom at the pane curve, at once under
  reduced motion; a glance arriving and leaving inside the card, and detached
  as a split; a tab opening, closing and reordered; a tab group folding and
  unfolding; a float leaving, and a tooltip that follows another with no fade;
  the notices closing up after one has gone; the selection's old row fading; a
  Sidebar row arriving and leaving; the plan's nodes gliding and its lines
  cross-fading; a status mark changing in its box; a button becoming busy at
  its own width; a message rising in and the transcript following; a tool
  row's block growing from the row; the composer growing at once.
