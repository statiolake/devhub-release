# Bringing the app to the design language

The ordered code changes that take `apps/desktop` from what it is
(`docs/design/critique.md`) to `docs/design-language.md` and the book
(`docs/design/book/`). Each step is small, leaves the suite green, and names
the guard that holds it afterwards. Most of steps 1 to 19 are done; what is open, line by line with the
source cited, is `docs/design/checklist.md`.

Paths are under `apps/desktop/src` unless they start with `docs/`.

## Conflicts with work in flight

The layout tree's shell is being rewritten now (`shell/pane/*`,
`shell/components/tabStrip/*`, `shell/components/sidebar/*`, `AppShell.tsx`,
and the parts of `shell/styles/shell.css` they use). So:

- **Steps 1–3 (tokens, primitives, guards) touch none of those files** and
  can land first. Step 1 only _adds_ tokens; nothing is removed until the
  last step.
- **Steps 4–6 (strip, panes, frame, Sidebar) are the conflict.** They should
  be done by, or directly after, the layout work, on its branch's result,
  not in parallel. Each is written below as a diff against the selectors
  that exist on main today (`.devhub-tabs`, `.pane-border`, `.pane-mark`,
  `.pane-placeholder`, `.sidebar-*`); if the rewrite renames them, the rule
  moves with the name.
- The strip's component API is affected in one place: step 4 adds the
  overflow count and the zoom control to `TabStrip.tsx`'s end, and marks
  (busy, unread) to a tab. If the layout work is adding the same, it should
  take the anatomy from the book rather than both doing it.
- `tabStrip.css`'s header comment cites `docs/design-language.md "The tab
strip"`; that section is now "Tab strip and tab". Fix the citation in
  step 4.

## 1. Tokens: add the new, keep the old

`shell/styles/tokens.css`.

1. Add, with the values of `docs/design/book/tokens.css`: `--inset`,
   `--gutter`, `--strip-height`, `--row-height-double`, `--fill`, `--fill-hover`,
   `--fill-pressed`,
   `--control-height-small`, `--statusline-height`, `--measure`,
   `--leading-tight`, `--leading`, `--leading-heading`, `--level-edge`
   (transparent; `--line-strong` in the Increase Contrast block),
   `--elevation-float`, `--elevation-modal`, `--radius-small`,
   `--radius-medium`, `--radius-large`, `--selection-focused`,
   `--titlebar-height`.
2. Change values: `--ink-tertiary` 30% → 38%; `--ink-selection` 14% → 10%;
   `--sunken` to the ink at 5% over the surface; `--ink-severity-wash` 8% →
   10%; `--icon-size-small` 14 → 12 (check each use: a few glyphs drawn at
   14 want `--icon-size`).
3. `model/themes/theme.ts` `shellPaletteOfTheme`: the chrome step 0.03 →
   0.04 (and the near-black lift to match).

Guards: `designLanguage.test.ts` "WCAG AA for the text tokens" already
reads `--ink-secondary`; `--tertiary` is deliberately not held to AA (it
carries no sentence), which the test's comment should say. New test "the frame is a step from the surface": for every
built-in theme, `|L(chrome) − L(surface)| ≥ 0.035` in OKLCH. `themes`
snapshot tests that pin the chrome's hex change with it.

## 2. Primitives: one hit target, one row, one float

`shell/styles/macos.css`.

1. **States once.** Add `.mac-hit` (hover `--wash`, active `--wash-strong`,
   `[aria-selected="true"]` `--selection`, `[data-current]`
   `--selection-focused`, `:focus-visible` the one focus mark (`outline: 2px solid
var(--focus-ring); outline-offset: -2px`: the element's own edge, 2px
   inward, never outside), `:disabled`
   `--tertiary`), as `.dh-hit` in `docs/design/book/components.css`. Move
   `.mac-list-row`, `.mac-icon-button` and `.mac-status-item` onto it and
   delete their own hover/active/focus rules.
2. **The row.** `.mac-list-row`: `min-height: var(--row-height)` (and
   `--row-height-double` with `[data-lines="2"]`), `padding: 0
var(--space-2)`, `--radius-medium`, parts `--space-2` apart; the second
   line `--text-small` / `--leading-tight` / `--secondary`. `Picker.tsx`
   sets `data-lines`.
3. **The float.** `.mac-float`: `--raised`, `--elevation-float`, no border;
   `[data-height="modal"]`: `--elevation-modal`, `--radius-large`. Replace
   every use of `--float-shadow`, `--shadow-dialog`, `--shadow-raised`,
   `--elevation-1…3` in `macos.css`, `toast.css`, `editor.css`, `side.css`,
   `conversation.css`, `tooltipPage.css` with one of the two, and delete the
   `border` that accompanies each.
4. **Controls.** `.mac-button`: drop `--shadow-raised` and its visible
   border; `border: 1px solid var(--level-edge)` (reserved, transparent) and
   `background: var(--fill)`, hover `--fill-hover`, pressed
   `--fill-pressed`, disabled `--wash` with `--tertiary`; kinds as
   `[data-kind]` (default = the tonal fill `--fill`, primary = the accent's fill,
   quiet = no fill until hover,
   destructive); focus is the hit target's mark, and on the primary and
   the destructive fill a 1px gap of the ground is cut inside it
   (`box-shadow: inset 0 0 0 2px var(--ground)` under the 2px inward
   outline). `--ground` is new: each surface sets it for what stands on it
   (the shell root `--chrome`, a pane's card `--surface`, `.mac-float`
   `--raised`, a well `--sunken`); nothing else sets it. A chip is
   `[data-size="small"]`; a segmented control is quiet buttons with the
   chosen one filled; a switch's track is a fill. `.mac-icon-button`: 24 with
   `--radius-medium`, `[data-size="small"]` 20 with `--radius-small` and a
   12 glyph. `.mac-field` (a select, a search field and the composer too): the well
   `--field` with a `--line` hairline; hover `--field-hover` and
   `--line-strong`; disabled `--field-disabled` and `--line-soft`; with the
   caret, the same focus mark; delete `--focus-edge`.
5. **Empty state.** `.mac-empty`: the glyph, title, sentence, one button.
6. **Content** (`docs/design-language.md`, Content): remove from every
   dialog, notice and picker the CLI form of an answer, ids and internal
   codes (`retired_key`, `unknown_command`, `keybindings[n].command`), and
   second lines that repeat the label. Agents keep finding questions
   through `pane asks`. Guard: a test over the message catalogue that no
   string shown to the person contains `devhub ` followed by a subcommand,
   or a parenthesised snake_case code.

Guards: `focusRing.test.ts` asserts the single form: no `outline-offset`
above 0 anywhere, and no `box-shadow` used as a focus ring except the
focused pane's (step 6.4), which is the pane's own look and not a control's. New test: no
`.mac-button` rule sets a border colour other than `--level-edge` or the
focus mark. Extend
`designLanguage.test.ts` `GUARDED` with `height`, `min-height`,
`line-height` (tokens only; `100%`, `auto` and `0` allowed). New test "a
migrated sheet states no state": no `:hover`, `:active` or `:focus-visible`
rule in a `MIGRATED` sheet other than `macos.css` sets `background` or
`outline` (start with an allowlist of today's offenders and shrink it step
by step, as `MIGRATED` grew).

## 3. Lines: give each strength its role

No visual change intended beyond removing doubles.

1. New test in `designLanguage.test.ts`, "lines have roles": in a
   `MIGRATED` sheet other than `macos.css`, no `dashed`; no border wider
   than 2px; `--line-strong` not used; `box-shadow` only `none`, an
   elevation token, or an inset 1–2px ring. Seed its allowlist with today's
   counts per file (`conversation.css` 82 borders, `macos.css` 19,
   `editor.css` 18, `side.css` 17, `settings.css` 15, `shell.css` 10) so it
   passes, then lower each as its family is done.
2. Replace `--edge` with `--line-strong` (control edges) or `--line` (a
   ring) at its four uses; `shell.css` `.conversation-direct`'s
   `border-bottom: 1px solid var(--wash)` with `--line-soft`.

## 4. The tab strip (conflict: do with the layout work)

`shell/components/tabStrip/tabStrip.css`, `TabStrip.tsx`.

1. `.devhub-tabs`: `height: var(--strip-height)`, `align-items: flex-start`,
   `padding: 0 var(--inset)`, `gap: 2px`, on the chrome; **delete**
   `box-shadow: inset 0 -1px 0 var(--line)`.
2. `.devhub-tab`: `height: var(--row-height)`, `min-width` 96,
   `--radius-medium` on every corner; **delete** `border-right` and the
   inset shadow. The current tab's ground is `--selection`; hover is the hit
   target's wash.
3. `.devhub-tab-close`: the small icon button (delete its own size, radius
   and hover). The dot stays.
4. `TabStrip.tsx`: a tab's `busy` (the spinner in place of the icon) and
   `unread` (the accent dot); "new tab" after the last tab; at the far end
   the overflow count (opens the picker on the tabs). Nothing in the strip
   says zoom: delete the zoom control there. Reordering: a tab is dragged
   along the strip (the Dragged state in its place, a 2px accent bar where
   it lands, the others still until the drop), beside `N`/`P`. Overflow order: details, then width to 96, then the tabs
   furthest from the current one. A tab is a drop target for a dragged pane
   (the drop mark), and the strip's end makes a new tab.
5. `shell/pane/PaneApp.tsx`: draw the strip with one tab too.

Guards: `dividerLayout.test.ts` and any test that expects the strip's line
change to expect none. New assertion in `designLanguage.test.ts`:
`tabStrip.css` contains no `border` declaration and no `box-shadow`.

## 5. Panes: cards and gaps (conflict: do with the layout work)

`shell/pane/panePage.css`, `PaneApp.tsx`, `PaneSeam.tsx`, the layout
geometry in `model/` that places panes (`windowLayout.ts` and what calls
it).

1. Geometry: the body is inset by `--inset` at the left, right and bottom
   (the strip's foot is the top gap; under the bottom gap is the status
   bar of step 27), and the seam between two panes is
   `--inset` wide instead of 1px. One constant, read by the layout and by
   the CSS (`--inset` is the fact; the model reads it once, as it reads the
   seam's width today).
2. `.pane-resident` (the card): `background: var(--surface)`,
   `border-radius: var(--radius-large)`, `overflow: hidden`, no border;
   under Increase Contrast `box-shadow: 0 0 0 1px var(--level-edge)`. The
   body's own ground becomes `--chrome`.
3. `.pane-border` (the gap): transparent at rest; under the pointer and
   while dragged, a grip (4 × 32, the accent) centred in it. Its grab is the
   whole gap. **Delete** the drawn line.
4. The focused pane: `box-shadow: 0 0 0 1px var(--focus-ring)` on the card
   itself (the edge outside the card, nothing inside, no glow); the
   `.pane-mark` overlay goes. Not drawn while a picker or a dialog has the keys, nor on a lone pane.
   A zoomed pane draws it: that is how zoom is said.
5. The handle: a new `PaneHandle.tsx`, one element in two sizes at the
   card's top right (at the inset, 20 high, `--radius-small`, `--raised`), icons
   only. At rest, only when the pane has state (stack, shared, zoom), a
   mark: the ground at 70%, one glyph per state. While the pointer is in
   the corner zone (48px down, 96px across, or the handle's width plus 24),
   on the handle, or a button of it has keyboard focus: the handle (grip;
   stack with the icon of the page beneath, back, detach; shared; zoom,
   on while zoomed; close), opaque with `--elevation-float`. The change is
   a transition of width, ground opacity and elevation over `--motion-fast`
   with `--ease-standard`; none under reduced motion. The buttons call the
   existing commands (`detach_page` for detach). Delete the "Zoomed" button.
   The handle is at the inset from the card's top and right. A browser
   page's web tabs keep 188px clear at their right end.
6. Drag: the handle's grip is the drag source. Drop targets: a pane's
   halves (split there), its centre (swap), a tab (move there), the
   strip's end (new tab). One drop mark (`--selection-focused`, 1px accent
   edge), drawn on the target, apart from the handle.
7. Shared pages: on every tab change the page is attached to the active
   tab's pane (a move and a resize). A slot (`.pane-placeholder`: the
   outline, the empty state naming the page and the live pane, no button,
   the whole slot the press target) is drawn only for the second and later
   panes of one shared page **in the same tab**; the live one is the one
   chosen last; closing it hands the page to the most recent remaining
   pane. Delete the cross-tab placeholder and its "Show here" button.
8. Zoom: the zoomed card fills the body inside the same gap and corners,
   with the focus edge.
9. Web content: `WebContentsView.setBorderRadius` for the card's lower
   corners. **To verify** that the Electron version in use has it and that
   it can round the lower corners only; otherwise the card keeps an 8px foot
   under the view.
10. `shell/terminal/terminal.css`: `padding: var(--inset)` (today
    `--space-1`), which also clears the card's corners.

Guards: `dividerLayout.test.ts` is rewritten: panes never touch each other
or the body's edge, and every gap is exactly `--inset` on whole pixels.
`paneSeam.test.tsx` keeps its resize cases with the wider grab. New tests:
a shared page in two tabs has no placeholder in either; two panes of one
shared page in one tab have exactly one live; a pane's handle is absent at
rest and present while the prefix is pending. `designLanguage.test.ts`:
`panePage.css` contains no `border` declaration.

## 6. The frame and the Sidebar (conflict: do with the layout work)

`shell/styles/shell.css`, `shell/components/sidebar/*`,
`shell/sidebar/sidebarPage.css`.

1. **Delete** `.app-shell[data-title-bar="shown"] .app-shell-content
.surface { border-top }` and `.sidebar { border-right }`. The Sidebar is
   the chrome; its right padding is 0 and the body's left gap is its inset.
2. Title bar: controls are `.mac-icon-button` at 24 (delete
   `--titlebar-control-size`); the lit control uses `--selection-focused`.
3. Sidebar rows become `.mac-list-row` (the one row): delete the Sidebar's
   layout tokens' uses, the drawn tree connector (`--sidebar-tree-line`),
   and the density blocks. The second line moves from `--tertiary` to
   `--secondary` at `--text-small`.
4. `.sidebar-section-actions` moves into a section heading row
   (`Sidebar.tsx`: a "Workspaces" heading with the two actions at its end).
5. Selection: `--selection`; `--selection-focused` while the Sidebar has
   the keys (it knows: the keyboard is in one of three places).

Guards: `sidebarRowLayout.test.ts` is rewritten for the one row (glyph at
the gutter, label at 40, in both the Sidebar and a picker: one test, two
mounts). `siblingRules.test.ts`, `windowBackground.test.ts` unchanged.

## 7. The one picker, command line, completion

Today the list control is already one (`shell/components/shell/Picker.tsx`:
one key table, one scorer); what is two is its hosts: `shell/picker/*`
mounts it as a sheet that drops from the window's top over a scrim, and
`editor/page/picker/Picker.tsx` mounts it as a panel over the Editor's
windows with a preview. The panel with the preview becomes the shell's one
picker and the sheet goes. Ordered so that both exist only inside this one
series of commits:

1. **The shell picker.** Move the Editor's host to
   `shell/picker/PickerPanel.tsx` (the float, 640 or 960, `--space-2`
   under the title bar, no scrim) with a source interface: `items`,
   `ordered`, `onQueryChange`, what choosing does, and `preview(row)`.
   `editor/page/picker/preview.ts` becomes the "file" preview kind in
   `shell/picker/preview/`; add the kinds conversation, page, tabs,
   notice, issue and text, each a still mount of the existing component.
   Resume (`pickers.ts`, `<C-s>`) moves to the panel and holds the last
   picker of any source. The Editor's pickers become four sources.
2. **The window's lists become sources**, one commit each, deleting the
   sheet as its source lands: `QuickPickSheet.tsx`, `TabPickerSheet.tsx`,
   `RecentlyClosedSheet.tsx`,
   `ThemePreviewSheet.tsx`, `AgentActionsSheet.tsx`,
   `IssueAssignmentSheet.tsx`, `AgentPickerSheet.tsx` (two steps). The
   extension API's quick pick calls the same panel.
3. **What is not a list becomes a dialog** (the dialog of step 8):
   `CloseConfirmationSheet.tsx`, `WorktreeCloseSheet.tsx`,
   `VoiceConsent.tsx`'s question, the socket change in Settings,
   `TrustReviewSheet.tsx`, `InjectionReviewSheet.tsx`,
   `AgentRenameSheet.tsx` (one field). Return takes the safe button where
   the other one destroys something. `ChordHelpSheet.tsx` becomes the keys
   float.
4. **Delete the sheet mount**: in `Picker.tsx` the portal to `sheetHost`,
   `cancelRow`, `onTyped` and the `is-confirmation` form; `PickerApp.tsx`'s
   sheet switch; `.mac-sheet`, `mac-sheet-in` and the picker's scrim in
   `macos.css` (a dialog is `.mac-dialog`, with its own scrim); `shell/picker/picker.css`'s sheet rules. The `anchor` form
   stays as the select's menu. No alias and no flag: after this commit
   nothing can mount a sheet.
5. The picker's inset is the frame's (8 and 16), not a menu's:
   `.picker-results` `padding: var(--inset)`; `.picker-header`
   `padding: var(--space-3) var(--gutter)`; `.picker-search`
   `padding: 0 var(--gutter)` with its glyph in a 16 box;
   `.picker-footer` `padding: var(--space-2) var(--gutter)`;
   `.picker-aside` `padding: var(--gutter)`; `.picker-toolbar` on the same
   lines. The input: `--row-height-double`, `--text-title`, no edge. Rows two
   lines by default (`data-lines="2"`). Header and footer on the one
   `--raised` with `--line-soft` dividers.
6. The command line (`.devhub-editor-cmdline`,
   `.devhub-editor-cmdline-field`): delete the inner field's border and
   ground and the outer `border`; it is the picker's float and input. Its
   error note (`.devhub-editor-cmdline-note`) loses its error-coloured
   border: the severity's icon and ink.
7. Completion (`editor.css`, Monaco's `--vscode-*` mapping): the float, rows
   `--radius-small`, selection `--selection-focused`; the details panel a
   second float `--space-1` beside it.

What the person would notice, and what is kept:

| Behaviour                                                                          | Window sheets (`shell/picker/`)                                                                   | The Editor's (`editor/page/picker/`)                                      | The one picker keeps                                                                     | Why                                                                   |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| The list control, its keys, its ranking                                            | `shell/components/shell/Picker.tsx`: one key table (`PICKER_KEYS`), one scorer (`model/fuzzy.ts`) | The same control                                                          | Unchanged                                                                                | They are already one; only the mount differs                          |
| Where it is drawn                                                                  | A sheet that drops from the window's top over a scrim, 560 wide                                   | A panel over the Editor's windows, 840 at most, a press outside closes it | The panel, over the window's body, no scrim                                              | The owner's decision; a list the person leaves at once needs no scrim |
| Preview                                                                            | None                                                                                              | Beside the list from 720 wide                                             | Yes, by the row's kind                                                                   | The decision                                                          |
| Resume (`<C-s>`: the last picker as it was closed, query and row)                  | No                                                                                                | Yes                                                                       | Yes, for every source, by the same key                                                   | A list the person narrowed is worth returning to anywhere             |
| A source that ranks itself (`ordered`: live grep) and sends its query on (`<C-q>`) | Not used                                                                                          | Used                                                                      | Kept as a source's option                                                                | Not every source is filtered locally                                  |
| Steps (`step`, `question`; Escape goes back a question)                            | Used (folder, then profile)                                                                       | Not used                                                                  | Kept                                                                                     | A second question is the same list again                              |
| Return on a confirmation                                                           | The safe answer is the first row, so Return takes it                                              | Has none                                                                  | Moves to the dialog: Return takes the safe button where the other one destroys something | The person's habit must not start destroying things                   |
| One line of typing (`onTyped`: rename)                                             | The field alone                                                                                   | Has none                                                                  | Moves to a dialog with one field; Return answers, Escape cancels                         | It is not a list                                                      |
| Multi-select                                                                       | None (the trust review's checkboxes are not this control)                                         | None                                                                      | None                                                                                     | Neither has it; nothing asks for it                                   |
| Choosing the other way (Option-Return, Command-Return)                             | The caller says what they do                                                                      | To the side, above                                                        | Kept: the entry says what they mean                                                      | Only the result's destination may differ                              |

Guards: `quickPick.test.tsx` (structure); the kind-colours test stays. Add
to the layout probe: the picker's top is `--titlebar-height + --space-2`.
A test that no module imports `sheetHost` for a picker, and that every
source's rows with a preview kind mount that kind. The motion check (step 20) for: open, narrow by typing, move the current row, close, resume.

## 8. Notices and dialogs

`shell/styles/toast.css`, `shell/toasts/*`, `macos.css`.

1. `.toast`: the float; delete the border and
   `.toast[role="alert"] { border-color }`; 360 wide.
2. The stack moves from bottom-right (`right: 12px; bottom: 12px`) to the
   body's top-right at the gutter.
3. The dialog (`shell/components/shell/Dialog.tsx`, `.mac-dialog`; built
   in step 7.3, where the sheets that are not lists move to it): 440
   wide, all corners `--radius-large`, hung under the title bar (not from
   the window's edge), over `--scrim`; its buttons end at the right, the
   default one last.
4. Notice history (the bell's popover): a float under the bell with no
   arrow; a heading row with "clear all"; then every notice raised (info
   too: `NOTICE_LEVELS` `info.kept` becomes true), newest first, each
   drawn as the notice was (mark, summary, detail, all of its actions,
   pressable while the fact holds) with its time where the close was. It
   is a component of its own beside `ToastStack.tsx`, sharing the notice's
   markup; `NotificationHistorySheet.tsx` (a picker of rows) goes.
5. Lifetime (`main/shell/noticeBoard.ts`): every notice, an error too,
   leaves after `general.notice_seconds`; only one bound to a condition
   (`conditions`: progress, a browser operated off screen) stays, exactly
   while the condition holds.
6. The copy button every error gets (`ToastStack.tsx`) goes: a notice's
   buttons are its actions, and its text is selectable.

Guards: `alertLifetime.test.tsx` unchanged; `zIndex.test.ts` unchanged.

## 9. The Editor's last lines

`editor/page/editor.css`.

1. The Editor's status line (`.devhub-editor-statusbar`, its mode's
   `--wash-strong` ground, its items) is not restyled: it is deleted in
   step 27, where its items become the Editor's items in the window's
   status bar.
2. Delete `.devhub-editor-messageline`, its keyframes and `--message-linger`:
   there is no message line. What it said either goes (a confirmation of what
   the person just did and can see) or is raised as an info notice (an answer
   the person asked for, a result not visible on screen).
3. The Editor's path line: `--row-height`, no line under it.

## 10. The conversation

`shell/conversation/conversation.css` (4,700 lines, 82 borders). In this
order, each its own change:

1. Column: `max-width: var(--measure)`, the gutter.
2. The person's message: a well; delete its border.
3. Tool rows: `.mac-list-row`; delete left rules (`border-left: 2px/3px`)
   and per-tool cards. Output in a well.
4. Cards (question, permission, plan): one `.conversation-card` (`--line`
   ring by inset shadow, `--radius-large`); delete the dashed variants and
   the waiting-coloured border (the mark says it).
5. Composer: the field at panel size.
6. Popovers: `.mac-float`; delete `--elevation-2/3` uses.

Guard: the "lines have roles" allowlist for `conversation.css` goes from 82
to the cards' and tables' few.

## 11. Browser toolbar, Settings, the rest

1. `shell/side/side.css` (a browser pane's chrome): toolbar
   `--strip-height` on `--surface`, `--line` under it (foreign content), the address as
   `.mac-field`.
2. `settings/settings.css`: `.settings-toolbar` loses its bottom line (the
   page is a card on `--surface` under it); `.settings-tab` keeps its
   structure (a glyph over a caption), `--radius-medium`, the current one
   on `--selection`; groups without boxes (`.sf-box`), rows parted by
   `--line-soft`; column `--measure`.
3. `web/web.css`: the bar loses its hairline (`--level-edge`); sheets use
   `--elevation-modal`.
4. `shell/tooltip/tooltipPage.css`, `shell/agents/*.css`,
   `taskManager/*.css`, `tokenManager/*.css`, `extensionPage/page.css`:
   radii and elevations to the new names; rows to the one row.

## 12. Delete the old tokens

`shell/styles/tokens.css`: remove everything the language's "Changes to
`tokens.css`" table lists under Delete and Rename, and `--canvas` from
`ipc/palette.ts` `paletteVariables` and, if frames are given it, the frame
script's `--devhub-canvas` (an extension that reads it is told, per "never swallow
an anomaly": report the unknown variable in the extension's problems).

Guards: `designLanguage.test.ts` `ANCHORS` drops `--canvas` (nine). The
existing "reads no custom property that nothing declares" test then proves
no sheet still reads a deleted token. A new count assertion keeps the token
file from growing back: the number of declarations in `tokens.css` is at
most a stated bound.

## 13. Extension pages: the public stylesheet (extension API 5)

After DevHub itself is on the tokens (steps 1 to 12), not before: the
contract is the language as it then stands. `docs/design-language.md`
section 10; the reference is `docs/design/book/extension.css`, the picture
`docs/design/book/extension.html`.

1. One source. The public sheet is generated from `shell/styles/tokens.css`
   and the primitives, not written beside them: a list of the public token
   names (the one fact) maps `--<name>` to `--dh-<name>`, and the primitive
   rules are emitted with the public class names. A test fails when a
   public name has no source or a value is written in the public sheet.
2. Injection. The frame script (`framesProtocol.ts` `withFrameScript`)
   injects the two stylesheets into every extension frame and rewrites the
   variables on a theme or contrast change. The `--devhub-<name>` anchors
   it gives today are replaced by `--dh-<name>` in the same change (no
   alias; the API version says so).
3. `ui.theme()` returns roles derived from the same public token list.
4. Versioning. The sheet carries its contract version (1); the extension
   API's version (5) states it. A guard snapshot of the public names fails
   on a removal or a rename, which needs a new version.
5. An extension that reads a `--dh-` name that does not exist is told in
   its problems (never swallow an anomaly).
6. No components are added to DevHub for extensions: what has no primitive
   is drawn by the extension.

## 14. Tabs inside a page

`shell/side/side.css` and the browser page's tab row.

1. One class for a page's own tabs (`.mac-inner-tabs`): row
   `--row-height`, the page inset above and beside, the last 188px clear
   for the pane's handle.
2. A tab: `--control-height-small`, `--radius-small`, `--text-small`, a 12
   icon, 2 apart; equal share between 64 and 160; current on `--wash` with
   `--primary` ink; the close only on the current tab and under the
   pointer; the overflow count after the new-tab button.

Guard: a layout test that the row's last tab never reaches the handle's box
at the handle's widest.

## 15. Tab groups for containers

The browser page's tab row; `tokens.css`.

1. Add `--group-1` to `--group-6`.
2. A container other than the kept session is a group: the chip (glyph by
   owner class, the container's name, never an id), its tabs over a 2px
   line in the group's colour. A colour is the lowest one no open container
   of that browser has, kept for the container's life.
3. The chip folds and opens its group; when the row runs out, groups fold
   by themselves (furthest from the current first, never the current one)
   before tabs leave into the count. A fold the person made is kept.
4. The toolbar's last slot names the current tab's container in full.

Guards: a test that no raw container id reaches the DOM; a test that the
colour of a container does not change while it lives.

## 16. Bound panes

`shell/window/*` (with the layout work).

1. Add `--bond`.
2. The gap between two bound cards draws the tie: the gap's width across,
   `--space-6` long, centred on the shared edge, under the resize grip.
3. One drag ghost and one drop mark for the pair; both members dim.

Guard: `dividerLayout.test.ts` gains a case: the tie is the only thing a
gap draws at rest.

## 17. A locked tab

`shell/components/tabStrip/*`, the pane's handle.

1. A locked tab draws the lock (12, `--secondary`) in place of the close.
2. A handle in a locked tab has no grip and no close.
3. A refused key sets `data-refused` on the lock for 480ms (the emphasis
   in `docs/design-language.md`, "A locked tab"); reduced motion drops the
   nudge. No notice is raised.

## 18. Status, flag, place chip, item link

`shell/styles/primitives.css`, `shell/components/sidebar/StatusMark.tsx`,
`shell/conversation/StatusMark.tsx`.

1. One `StatusMark` for every state: the shapes and colours in
   `docs/design-language.md`, "Status, flag, place chip, item link"; the two existing
   components become it. Its word is its accessible name and its tooltip.
2. `.mac-flag` (the pill, three tones) replaces `.orchestrator-node-flag`
   and the board's own chips.
3. The place chip, one component: `shell/conversation/DevhubLink.tsx`'s
   `Chip` moves to `shell/components/PlaceChip.tsx` and gains the kind's
   glyph and a `small` size. `.devhub-link`, `.orchestrator-chip` (the
   Workspace chip and `LinkChip` when its link is a `devhub:` one) and
   `.orchestrator-node-pill` are deleted and their uses render
   `PlaceChip`. A plain URL that is not an Issue or a pull request stays a
   link in the accent.
4. The item link: `ItemRow.tsx`'s `Row` gains an inline form (glyph in the
   state's colour, number, title; no meta line, no hairline) used wherever
   an Issue or a pull request is named in a line. There is no label and
   value primitive; `.orchestrator-popover-facts` goes (step 19).

Guard: a test that every `AgentStatus` and every `TaskStateKind` has a mark
with a shape no other state has.

## 19. The Orchestrator plan (a restyle)

`shell/agents/orchestrator.css`, and the markup of `OrchestratorScreen.tsx`,
`OrchestratorSummary.tsx` and `OrchestratorComposer.tsx` only where a
primitive replaces a local one. `planGraph.ts`, the edges, the counts and
what a press does do not change; what a node and the popover lose is item 6.

1. Counts: `summaryGroups` (`OrchestratorSummary.tsx`) loses its last
   group: 待機, 未読込, ゲート, 放置. What is left is not drawn on the page:
   it becomes the plan's status items in step 27, where the page's header
   goes too. `barFoot` in the popover's placement no longer subtracts a
   band.
2. Node: a card, `--radius-large` (the app's `--radius-panel`, unchanged
   in size); the state word becomes the status primitive
   (mark and word); the one flag becomes the flag pill; Agent marks come from the
   one status vocabulary.
3. Node edges: asking = accent hairline and a 3px `--selection-focused`
   ring (no blur); hover and focus = the focus edge with no shadow; the
   others as today, in tokens. The pin (`PinToggle`, `--pinned`, the
   always-drawn edge of `[data-pinned]`) and the ripple
   (`orchestrator-node-ripple`, 2400ms) stay as they are.
4. Popover: the float (`.mac-float`) at `--radius-large`, placed as today
   (`placeBeside`); `TaskFacts` becomes one wrapping line: the Workspace and
   the Agent as place chips, the Issue and pull requests as item links (no `dl`,
   no labels); the head keeps
   `PinToggle`.
5. `PopoverFoot`: one composer, the conversation's component, always
   present for an open task; its send answers when a question is pending
   and instructs otherwise. `AnswerComposer` and `InstructComposer` stop
   being two fields.

6. **Remove from the screen, in one pass** (owner decision: the details
   show less, and deadlines are shown nowhere; the data stays in the plan
   for the leader). All in `shell/agents/OrchestratorScreen.tsx` unless
   said:
   - `PopoverHead`: the estimate (`見積もり`), the workflow step and Project
     (`ステップ`), the flags line. The pin toggle stays in the head.
   - `TaskFacts`: the question's age, `起票者`, `リクエスト`, the instruction
     row, `開始`, `待機の確認`, `期限` / `最遅終了` with its risk word, `要対応`,
     and the before / after node links. What stays: the Workspace, the
     Agent pills, the Issue and pull request rows (`ItemRow.tsx`), the
     question, `PopoverFoot`. A row with no value is not rendered.
   - `nodeFlags`: the gate's `期限超過` and the three time risks of
     `RISK_WORDS` (`overdue`, `late`, `behind`; `model/taskState.ts`).
     Also `後片付け保留` (the state says it), `範囲の衝突`
     (`scope_conflict`; the scope concept is leaving the app), the
     void-gate flag `自分自身を待つゲートは無効` (such gates are dropped on
     load) and the `+N` overflow with `FLAGS_SHOWN`. Only `キュー待ち`
     stays.
   - The node's meta line for a gate: `予定 <time> · <due words>`; the same
     words in the node's description (the `予定 …（…）` entry).
   - The gate's popover: its `期限超過` flag and its `予定` row.
   - The task page's deadline line (`deadlineOf(task)` with `dueWords`).
   - `orchestrator.css`: the error edge of
     `.orchestrator-node[data-stalled]`, `[data-risk="late"]` and
     `[data-risk="overdue"]`; `data-stalled` and `data-risk` leave the
     node's markup.
   - `dueWords` goes if nothing else uses it.

Guards: `orchestratorScreen.test.tsx` drops the assertions on the removed
rows and on `data-risk`, and asserts that no deadline text is rendered in a
node or a popover; add a
test that the popover of a task with and without a pending question has
exactly one composer.

## 20. Motion: the rule and its guards

`docs/design-language.md`, section 11, is the list; `docs/motion.md` and
`docs/pane-motion.md` are the rules. No new token. Each of steps 21 to 26
adds the motions marked "new" for one area, and each is verified the same
way, called **the motion check** below:

- a unit test where the motion is planned in code (a FLIP plan, a pane
  track): first frame equals what was seen, last frame equals the layout;
- in simulated use (`docs/simulated-use.md`, `test/sim/launch.mjs`), a
  recorded sequence of the change: frames captured every 16ms from the
  input to rest (`perfProbe.ts` marks the input), checked by eye and by
  script for: something is between the first and the last picture (not a
  cut); the last frame equals a still taken 500ms later (no snap after);
  the input's effect (focus, selection, text) is in the first frame;
- the same sequence with `prefers-reduced-motion: reduce` emulated: the
  frames show what the row's RM column says (no travel, no scale).

1. `motionRules.test.ts`: add the handle's width to the listed exceptions
   (it is absolutely placed and moves nothing else), or draw it with a
   clip instead if the open question on the decisions page is answered
   that way.
2. Move the off-token motions onto the tokens: `mac-alert-in` (140ms
   ease-out) and `mac-sheet-in` (160ms) to `--motion-base`,
   `--ease-enter`; `row-exit` (180ms ease-in) to `--motion-base`,
   `--ease-exit`.
3. A guard in `designLanguage.test.ts`: no duration or `cubic-bezier`
   literal in a migrated sheet outside `tokens.css`.

## 21. Motion: panes

`shell/pane/*`, `shell/grid/paneMotion.ts`.

1. Wire `paneMotion.ts` to the layout tree: split, close, move, swap,
   rotate, equalize (167ms), a key's resize step (83ms; a held key and a
   drag 0), zoom and unzoom (250ms). A terminal's cells are never
   animated: the card's clip and the whole grid travel, as
   `docs/pane-motion.md` says.
2. The focus edge: `transition: box-shadow var(--motion-fast)
var(--ease-standard)` on the card; both cards turn in the same frame.
3. The glance: the arriving page `--motion-base` / `--ease-enter` (fade,
   `--motion-rise`, `--motion-scale-in`) inside the card; leaving
   `--motion-exit` / `--ease-exit`; detaching is a split (167ms) whose
   new pane holds the detached page and whose old pane shows the page
   beneath from the first frame.
4. Bound panes: the planner treats a bound pair as one rectangle; the
   bond mark fades `--motion-fast` in, `--motion-exit` out.
5. The handle (already specified); a count's number cross-fade (two
   stacked spans, `--motion-fast`). The status bar's own fade is step 27.
6. Drag: the ghost fades in (`--motion-fast`) and follows the pointer
   with no motion; the drop preview cross-fades between places; the drop
   is a move (167ms) that starts from the ghost's rectangle.
7. A browser pane (`WebContentsView`) during a pane motion: see the open
   question on the decisions page; the default is a captured still that
   travels, the live view put at its final bounds on the last frame.

Verified by the motion check for: focus to another pane, split, close,
zoom, a glance in and out and detached, a bound pair resized, a drop.

## 22. Motion: tabs

`shell/components/tabStrip/*`, a page's inner tabs, `shell/glide.ts`.

1. Open: the tab arrives (`--motion-base`, `--ease-enter`), the tabs
   after it glide (240ms, FLIP). Close: `--motion-exit`, then the glide.
2. Reorder by drag: the others glide; the dropped tab glides from the
   pointer to its place.
3. A tab group folds: its tabs leave (`--motion-exit`), what follows
   glides; unfolds: the glide, then the tabs arrive.

Verified by the motion check for: open, close, reorder, fold, unfold.

## 23. Motion: floats

`shell/styles/macos.css`, `shell/picker/*`, the plan's popover, the
tooltip.

1. One arrival (`--float-arrive` at `--motion-base`, `--ease-enter`, from
   `--motion-scale-popover`) and one leaving (`--motion-exit`,
   `--ease-exit`) for the picker, the palette, a drawn menu, a popover.
   A float that leaves stays mounted for its leaving and takes no input.
2. A tooltip: `--motion-fast` in after its delay, `--motion-exit` out;
   none when it follows another within 300ms.
3. A dialog: the scrim `--motion-fast`, the panel as a float; both leave
   over `--motion-exit`. Keys typed while it arrives go to it.

Verified by the motion check for: the picker opened and dismissed, the
plan's details opened and closed by Back, a dialog confirmed.

## 24. Motion: notices

`shell/styles/toast.css`, the notice stack, the bell.

1. Leaving (`--motion-exit`, `--ease-exit`), the same for a timeout and
   for the close button; then the notices after it glide into its place
   (240ms, FLIP), starting when it has gone.
2. The bell's count: a number cross-fade (`--motion-fast`); the badge
   pops in from none (`--motion-slower`, `--ease-pop`) and fades to none.
3. No motion differs by severity.

Verified by the motion check for: one notice arriving and timing out,
the middle of three dismissed, the count going 0 → 1 → 2 → 0.

## 25. Motion: rows, lists and the plan

`shell/styles/shell.css`, `shell/agents/OrchestratorScreen.tsx`,
`orchestrator.css`.

1. Selection: the new row's ground in the first frame; the old row's
   fades (`--motion-fast`).
2. The plan when it changes: a node that appears arrives
   (`--motion-base`); one that leaves fades (`--motion-exit`); nodes that
   change place glide (240ms, FLIP on the node's HTML box, one clock);
   the lines are two stacked drawings, the old fading out and the new in
   (`--motion-slow`, `--ease-standard`) on their HTML wrappers, never a
   transform inside the SVG.
3. A status mark changing state: old and new stacked in the mark's box,
   cross-faded (`--motion-fast`); the check pops (`--motion-slower`,
   `--ease-pop`). One `StatusMark` (step 18) does it everywhere.
4. A flag: arrives `--motion-base`, leaves `--motion-exit`.

Verified by the motion check for: selection moved by key in the Sidebar,
a task finishing in the plan (its node leaves, its dependents move to the
first column, the lines change), an Agent going working → asking → done.

## 26. Motion: controls

`shell/styles/macos.css`.

1. A button becoming busy and done: the glyph and the spinner stacked,
   cross-faded (`--motion-fast`); the width fixed.

Verified by the motion check for one busy button.

## 27. One status bar

`docs/design-language.md`, Status bar; `docs/design/book/statusbar.html`.
One change, no shims: when it lands no pane has a status line and no page a
bar at its top.

1. **The registry**, in the shell (`shell/statusBar/`): a page registers
   items `{ id, side, order, icon?, text | count, tone?, tooltip, press? }`
   under its page id and replaces them as its state changes; `press` is a
   command id. The registry is the one fact: the bar derives from it and
   from which pane has the keys (the pane that gets them back while the
   Sidebar, a picker or a dialog has them).
2. **The bar**: `StatusBar.tsx` under the body in the window's layout,
   `--statusline-height`, on the chrome, padded `--inset`; always mounted.
   The layout geometry gives the panes the body less the gap and the bar
   (`model/windowLayout.ts` and what calls it; one constant, as the gap is).
   Items are `.mac-status-item` on the hit target; a toggle is a
   `role="switch"`; a count uses `motion.tsx` `Count`; the items of a page
   fade in and out with `Lingers` (`--motion-fast`), keyed by page.
3. **A command** to focus the bar (`ステータスバーへ移動`), roving focus
   with Left and Right, Escape back to the pane; the bar is a
   `role="toolbar"` named for the page.
4. **The Editor registers** its mode, branch, problems, position, language
   and language servers (the items `.devhub-editor-statusbar` draws today,
   a server's contributed item among them). Delete
   `.devhub-editor-statusbar`, `.devhub-editor-statusbar-mode` and the
   line's markup; the Editor's page ends at its inset.
5. **The conversation registers** its switches as toggles on the right
   (direct talk; a page's switches and options
   are always `side: "right"`). Delete `ConversationBand` and its mount
   in `ConversationPane.tsx`, and `shell.css` `.conversation-direct`.
6. **The plan registers** its counts (`summaryGroups`), the run mode (one
   item for the current mode; its command opens the picker on `MODES`) and
   GitHub (its command opens the card `GitHubPill` opens today, hung over
   the item). The request becomes a command in the palette with its key.
   Delete `.orchestrator-board-header`, `RequestButton`'s button,
   `ModeControl`'s segmented control and `.orchestrator-summary`; the
   graph starts at the card's inset.
7. **Delete** `macos.css` `.mac-page-status` and the rule that keeps it
   clear of the handle (`pane/handleSpan.test.tsx`,
   `styles/directBannerLayout.test.ts` go with what they test).
8. **A terminal registers** its mode (ノーマル; in scrollback mode
   スクロールバック with its selection's unit, from `scrollMode.ts`'s
   `anchor` and `unit`) and its title (what its tab shows); while its tab
   broadcasts, the broadcast item, whose command turns it off. A browser
   registers nothing.
9. The mode slot: an item marked as the page's mode is always first on the
   left and drawn `--primary` medium; the Editor's and the terminal's are
   that one item kind.

Guards: `designLanguage.test.ts` "one status bar": `.mac-status-item` is
used only by `shell/statusBar/`, and no sheet outside it has a selector
containing `statusbar`, `statusline` or `page-status` that sets
a position or a height. A test of the registry: the bar shows the focused
pane's top page's items, keeps them while a picker is open, and is empty
the same height whatever page has the keys (the panes' boxes do not
change when the keys go from an Editor to a terminal, a conversation or
the plan). `orchestratorScreen.test.tsx`: the board
renders no header. The app smoke test: an Editor pane and a terminal side
by side have cards of the same height. Then simulated use: move the keys
between an Editor, a terminal, a conversation and the plan in both themes
and compare with the book.

## 28. The command line: the history's picker, with completion

`docs/design-language.md`, Picker and command line;
`docs/design/book/pickers.html`. After step 7 (the one picker).

1. `:` and the prefix's `:` open the shell picker with the command line as
   its field (`editor/page/CommandLine.tsx` becomes the picker's input in
   its code form; `editor/page/lineLayer.ts`'s own layer goes). One entry;
   the two keys differ in nothing after it.
2. **The history source**: the command lines run, newest first,
   de-duplicated, persisted (the mirror the line already keeps of main's
   history); filtered by the picker's fuzzy scorer; opened with no row
   selected (`noselect`, a property of the source, not a second list).
3. **Completion** is the Editor's completion menu mounted at the field's
   caret: commands scored on label, English name and id; after a command
   and a space, that argument's candidates. No candidate selected until a
   key selects.
4. **The preview kind "command"**: name, English name, usage, one
   sentence, for the menu's selected candidate, else the selected history
   row, else the typed command.
5. **Keys**, in the one binding table: with the menu open, Down, Up,
   `<C-n>`, `<C-p>` move in it and `<Tab>` or `<CR>` inserts the selected
   candidate; `<C-e>` closes it; with it closed the same keys move in the
   history, `<CR>` runs the selected row and `<Tab>` puts it in the field;
   with nothing selected `<CR>` runs the typed text; typing reopens the
   menu; `<Esc>` leaves. Update `docs/keybindings.md`, "Where it is typed".

Guards: tests of the key table above, state by state (menu open with and
without a selection; menu closed with and without a selected row); a test
that `<CR>` straight after typing runs the typed text and never a history
row; the history survives a restart and holds no duplicate. Simulated use
in both themes against the book's three figures.

## After each step

`scripts/test-local.sh --changed`; before pushing, the full suite. After
steps 4–8, simulated use (`docs/simulated-use.md`) of what changed, with
screenshots in both themes compared against the book's composition pages:
tabs of mixed kinds, splits three deep, zoom, the picker, a notice, a narrow
window.
