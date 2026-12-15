# The UI as it is: an audit

What is wrong with the look of DevHub today, read from the screenshots
(`docs/design/critique-shots/`, cut from the simulated-use shots of main on
2026-12-14) and from the stylesheets under `apps/desktop/src`. Each finding
names the file and selector. The answer to each is in
`docs/design-language.md`; the pictures are in `docs/design/book/`.

The owner's words: the design is simply ugly; a border suddenly cuts between
the tab strip and the body; some places have borders and some don't; spacing
is not used well; what happened to the design language?

The short answer to the last question: the language named tokens and
primitives but never said **when a line is drawn**. Every sheet answered
that for itself, so every sheet answered differently.

## 1. There is no rule for separation

The same relation (one region beside another) is drawn five ways.

| Where                            | How it is parted today                                          | File, selector                                                               |
| -------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Title bar ↔ Sidebar             | nothing (same ground)                                           | `shell/styles/shell.css` `.title-bar`                                        |
| Title bar ↔ body                | `--line-strong` on the body's top                               | `shell.css` `.app-shell[data-title-bar="shown"] .app-shell-content .surface` |
| Sidebar ↔ body                  | `--line-strong`, 1px                                            | `shell.css` `.sidebar` (`border-right`, `--sidebar-edge`)                    |
| Tab strip ↔ body                | `--line` as an inset shadow, twice (the strip's and each tab's) | `shell/components/tabStrip/tabStrip.css` `.devhub-tabs`, `.devhub-tab`       |
| Tab ↔ tab                       | `--line` on each tab's right                                    | `tabStrip.css` `.devhub-tab` (`border-right`)                                |
| Pane ↔ pane                     | `--line`                                                        | `shell/pane/panePage.css` `.pane-border::after`                              |
| Editor window ↔ its status bar  | `--line` and a change of ground to `--chrome`                   | `editor/page/editor.css` `.devhub-editor-statusbar`                          |
| Conversation ↔ its direct band  | `--wash` used as a border colour                                | `shell.css` `.conversation-direct` (`border-bottom: 1px solid var(--wash)`)  |
| Picker's header ↔ input ↔ list | a change of ground and a line, twice                            | `shell/styles/macos.css` (the picker's header and footer bands)              |

So the frame has two line strengths (`--line-strong` around the Sidebar and
under the title bar, `--line` under the strip) meeting at one corner, and
the strip's line is the weaker of the two although it is the one that cuts
through the thing the person is looking at.

Counted over the sheets: `conversation.css` 82 borders (13 `--line`, 38
`--line-soft`, 8 dashed, widths 1, 1.5, 2 and 3px), `macos.css` 19,
`editor.css` 18, `side.css` 17, `settings.css` 15, `shell.css` 10. Four line
strengths exist (`--line-soft`, `--line`, `--line-strong`, `--edge`) and no
sentence anywhere says which is for what.

## 2. The tab strip and what is under it

`critique-shots/strip-light.png`, `critique-shots/strip-dark.png`.

- **The current tab is cut from its body in effect, though not in code.**
  `.devhub-tab[aria-selected="true"]` drops its own bottom shadow, so the
  tab does open into the body. But every other tab keeps the shadow _and_ a
  right border, and `.devhub-tabs` draws the same shadow across the rest of
  the strip to the window's edge. What the eye sees is a ruled line with a
  gap in it and boxes hanging from it: the line is the figure, the tab is
  the hole.
- **In the dark theme the lines are the brightest thing in the frame.**
  `--chrome` is _darker_ than `--surface` there, and `--line` is the ink at
  14%: lighter than both grounds it parts. The strip reads as a wireframe.
- **Four grounds in the first 90 pixels** in the shots: the title bar, a
  band holding the kinds (ターミナル / ブラウザ / エディタ / グループ), the strip, the body. The
  band is a different grey from the title bar above and the strip below, in
  light, and the same as neither in dark. (The band belongs to the
  Workspace view that `docs/decisions/layout.md` step 4 deletes; it is in
  the shots of the day. If it survives in any form it must not be a ground
  of its own.)
- **The strip is flat and full-height** (`.devhub-tab` has no height of its
  own, no radius, `padding: 0 var(--space-1) 0 var(--space-2)`), so the
  current tab touches the band above it: a white box abutting a grey band
  abutting a lighter grey bar.
- **The terminal's ground is not guaranteed to be the tab's.**
  `.pane-resident` paints `var(--terminal-background, var(--surface))` while
  the current tab paints `--surface`. They are equal only because the theme
  makes them so; nothing says it.

## 3. Borders that are there and borders that are not

- **A notice says "error" three times**: a red mark, a border tinted with
  the error at 38% (`shell/styles/toast.css` `.toast[role="alert"]`), and
  `--shadow-raised`. Other notices have a neutral border. A picker has a
  shadow and no border; the command line has a border, a shadow, and inside
  it a field with an accent border (`editor.css` `.devhub-editor-cmdline`,
  `.devhub-editor-cmdline-field`): two boxes around one line of text
  (`critique-shots/cmdline-light.png`).
- **Buttons**: `.mac-button` has `--line-strong`, `--raised` _and_
  `--shadow-raised`. Fields have another edge (`--edge`). Settings' boxes
  have `--line`. Cards in the conversation have `--line-soft`, `--line`, a
  dashed `--line`, or a ring by `box-shadow`, by no visible rule.
- **Thirteen elevations**: `--elevation-0…3`, `--elevation-1-shadow`,
  `--elevation-2-shadow`, `--float-shadow`, `--float-shadow-near/far`,
  `--shadow-raised`, `--shadow-dialog`, `--shadow-soft/mid/deep`. A picker
  uses `--shadow-dialog`, the Editor's command line too, the completion menu
  `--float-shadow`, a conversation's popovers `--elevation-2` and `-3`.
- **The picker greys the whole window** (`.mac-scrim`) for a list the person
  dismisses with one key, and hangs from the window's very top edge over the
  title bar with square top corners (`.mac-sheet`,
  `border-radius: 0 0 var(--radius-card) var(--radius-card)`): a macOS sheet
  of a decade ago (`critique-shots/picker-light.png`).
- **Three grounds inside one float**: the picker's header and footer are
  bands of `--chrome` around a `--raised` list, each with a line.

## 4. Spacing and alignment

- **Nothing shares a left edge.** In `critique-shots/window-light.png` the terminal's
  text starts 4px from the pane (`shell/terminal/terminal.css`,
  `padding: var(--terminal-margin, var(--space-1))`), the tab's icon 8px, the
  band's first segment about 14px, the Sidebar's glyph about 14px from the
  window, its label about 36px. Five lines for five things.
- **The Sidebar's geometry is fourteen tokens** (`--sidebar-row-inset`,
  `--sidebar-text-inset`, `--sidebar-tree-line`, `--sidebar-tree-gap`,
  `--sidebar-agent-glyph-inset`, `--sidebar-agent-indent`,
  `--sidebar-agent-text-inset`, `--sidebar-glyph-width`,
  `--sidebar-glyph-ink`, `--sidebar-glyph-stroke`,
  `--sidebar-glyph-optical-shift`, `--sidebar-row-gap`,
  `--sidebar-section-gap`, `--sidebar-scroll-inset`) in two densities, none
  of which any other list uses.
- **Two actions float between Sidebar rows** (`shell.css`
  `.sidebar-section-actions`): an Issue target and a plus, right-aligned in
  a gap, belonging to nothing (`critique-shots/sidebar-light.png`). In the same shot
  a row carries a spinner _and_ a plus at its end, and a child is tied to
  its parent by a drawn connector.
- **Heights are literals per sheet**: a picker row is `min-height: 30px`
  (`macos.css` `.mac-list-row`), a Sidebar row 26 or 30 by density, the
  title bar 38, a tab whatever its strip is, the status bar its frame's,
  the close button `20px` with `--radius-control` while `.mac-icon-button`
  is `20px` and the title bar's is 22.
- **Row padding does not derive from anything**: `.mac-list-row` is
  `--space-1` by `--space-3`, a Sidebar row `--row-pad-block` (3 or 5px), a
  status item `--space-1`, a tab 0 by 4/8.
- **The line height is `15.5 / 13`** (`--line-height-ui`): no bar or row can
  land on the 4px grid with it.

## 5. Type and ink

- **Text set in `--tertiary`** (the ink at 30%, about 2:1): the Sidebar
  row's second line and the empty Sidebar's sentence among them (`shell.css`
  has eight `color: var(--tertiary)` declarations, not all of them marks). The language says tertiary is "never for text that must be
  read", and then specifies it for the branch name.
- **`--text-micro` is 9px.**
- **Weights without a rule**: the title is semibold, a selected Sidebar row
  semibold, a Workspace medium, a notice's summary medium, a picker's title
  semibold, the band's selected segment bold.
- **Two selections that mean the same**: `--selection` (neutral) in the
  Sidebar, `--select-wash` (accent) in pickers. Which one a list uses
  depends on which file drew it, not on anything the person can see.

## 6. Focus and state

- **The focused pane's mark is the darkest line in the light theme**
  (`panePage.css` `.pane-mark`, a full-strength accent hairline) and is
  drawn beside seams of `--line`, so a split looks like two different kinds
  of border (`critique-shots/panes-light.png`).
- **A dimmed place is a flat grey with a word in `--tertiary`**
  (`.pane-placeholder`): it does not say it is a button, though it is one.
- **Focus rings come in three forms**: `outline: 2px solid` (the notice),
  `box-shadow: inset 0 0 0 2px` (`.direct-switch`), `--focus-edge` (a 1px
  mix for fields), and `box-shadow: 0 0 0 2px` in the conversation.
- **Hover is written per component**: `--wash`, or
  `color-mix(in srgb, var(--primary) 4%, var(--chrome))` (the tab), or
  `color-mix(… 12%, transparent)` (the tab's close), or `--wash-strong`.

## 7. Light against dark

- The frame is darker than the body in both themes, which is right, but in
  dark the step is from about `#0b0c0d` to `#121314` (0.03 in lightness,
  lifted near black): too small to part anything alone, which is why the
  lines look necessary there.
- Lines are the ink at a strength, so they are _dark_ on light and _light_
  on dark. A structure made of lines therefore inverts its figure between
  the themes; a structure made of steps does not.
- The light picker's selection is a saturated blue wash across the whole
  row while the Sidebar's is grey; in dark both are near-black and cannot be
  told apart.

## 8. What the language itself got wrong

`docs/design-language.md` before this change:

- It specified the strip as "a row on `--chrome` with a hairline under it,
  each tab divided from the next by a hairline". The line the owner
  complains of is the language's own.
- It listed primitives and tokens but had no section on surfaces, no
  spacing rule beyond "4px steps", no heights, no alignment, no states
  table. Every widget's paragraph restated its own hover, selection and
  padding.
- It named radii by user (`--radius-tag`, `--float-radius`, `--radius-row`,
  `--radius-control`, `--radius-panel`, `--radius-card`): six tokens, four
  values (3, 4, 6, 6, 10, 12).
- Its guard (`designLanguage.test.ts`) checks that a sheet writes no literal
  colour or length. It passes for a sheet that uses eighty borders of
  tokens. The guard holds the vocabulary, not the grammar.
