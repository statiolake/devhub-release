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
- **Browser.** Its tabs have no icon, and the new-tab button is in the toolbar.
  A web page's upper corners, under the toolbar's line, are rounded with its
  lower ones, where a ground flush to its container is square on its other
  sides: Electron's `View.setBorderRadius` rounds all four
  (`main/browser/tabViews.ts`, rule g). The toolbar's line follows them
  (`shell/pageHost/pageHost.css`). Not yet looked at on macOS.
- **Picker.** No source gives a row its keys across the bridge
  (`QuickPickRowWire`), and the foot is drawn only for a note, not to say what
  the keys do here.
- **Sizes of their own.** An item link's glyph is 14 and the plan's pin box
  18, neither a step of the scale. A stroke is as wide as each glyph has it, with
  no rule for which. A field's edge is under 3:1
  on its ground until Increase Contrast.
- **Strengths of their own.** The opacities and the mixes a guard counts
  (`opacity.test.ts`, `mixStrength.test.ts`): each to take an ink or go.

## To be looked at

What each should be is `docs/design-language.md`'s; named here is what to look
at.

In both built-in themes, and in one made from a terminal palette with a
near-black background (the chrome is lifted to a visible step). The guard
holds the step and AA for the two inks; it does not see a state's colour used
as text.

- **Sidebar.** The foot gains a divider only when the list scrolls under it.
  The Orchestrator's work is one column under its row, with no headings, with
  two managed Workspaces.
- **Panes.** A bound pair dragged: both dim, one ghost, one drop mark. The
  handle in a locked tab holds zoom only.
- **Status bar.** Its items while the Sidebar, a picker, a dialog or the bar has
  the keys, in a window that is not key, and in one with no pane. An item's text
  on the wash and pressed, for contrast.
- **Terminal.** Where what is left after whole cells goes, resized a pixel at a
  time.
- **Editor.** The gutter of a file with an error. The current line's band,
  rounded only at the card's corner. Every squiggle, a faded range and a struck
  one. Hover and signature help at their largest. The Markdown preview's tie, and a link in it opening in its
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
