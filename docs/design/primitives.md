# The primitives: one of each

What `docs/design-language.md` names once is implemented once. This note
says where: the name, what to import or which class to write, its
attributes, and nothing else. A surface draws these and never a control of
its own; a need this list does not meet goes to whoever owns the shared
layer (`shell/styles/tokens.css`, the `mac-*` classes in
`shell/styles/macos.css`, `shell/components/`), not into a sheet.

Paths are under `apps/desktop/src/`.

## Controls

| Primitive         | Write                                                                                         | Attributes                                                                                                                                                                                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Button            | `<button class="mac-button">`                                                                 | `data-kind`: none (default, tonal), `primary`, `quiet`, `destructive`. `data-size="small"` is the chip (20). `disabled`. `data-busy` with `BusyGlyph` inside.                                                                                                                                                                  |
| Busy button       | `BusyGlyph` from `shell/components/BusyGlyph` round the label or glyph                        | The button says `data-busy` while it works; its width does not change.                                                                                                                                                                                                                                                         |
| Icon button       | `<button class="mac-icon-button">` holding one `svg`                                          | In a bar 24 with a 16 glyph; `data-size="small"` in a row or a tab (20, glyph 12). On: `aria-pressed="true"` or `data-on`.                                                                                                                                                                                                     |
| Field             | `<input class="mac-field">`, `<textarea class="mac-field" data-size="panel">`                 | Error: `aria-invalid="true"` and a `<p class="mac-field-note" data-tone="error">` under it. `disabled`. `data-size="panel"`: the composer, a field of many lines.                                                                                                                                                              |
| Select            | `<select class="mac-popup">`                                                                  | The field with its chevron.                                                                                                                                                                                                                                                                                                    |
| Checkbox          | `<input type="checkbox" class="mac-checkbox">`                                                | `checked`, `disabled`. One of several that may each be on.                                                                                                                                                                                                                                                                     |
| Switch            | `<input type="checkbox" class="mac-switch" role="switch">`                                    | `checked`. A setting that takes effect at once; it stands at its row's right.                                                                                                                                                                                                                                                  |
| Segmented control | `<div class="mac-segmented" role="radiogroup">` of `<button class="mac-button" role="radio">` | The chosen one: `aria-checked="true"`, and nothing else (no `aria-pressed`).                                                                                                                                                                                                                                                   |
| Hit target        | `class="mac-hit"` on anything else pressed                                                    | Hover, pressed, `aria-selected="true"` (selected), `data-current` (the selected one of the list with the keys), `disabled`. In a tree, `aria-selected` and `data-current` sit on the `role="treeitem"` that holds the row and its children: the row is its first child and is drawn from it. Never restate a state in a sheet. |
| Keycap            | `<kbd class="mac-keycap">`                                                                    | The keys as `displayKeys` says them. Never inside or beside a button: a control's key is in its tooltip.                                                                                                                                                                                                                       |
| Badge             | `<span class="mac-badge">`                                                                    | `data-tone="attention"`: one that asks.                                                                                                                                                                                                                                                                                        |

Words only a screen reader gets (a button's "Copied", a surface's title)
are `class="mac-sr-only"`; a sheet writes no clipped 1px box of its own.

Focus is no class: the global `:focus-visible` rule (`tokens.css`) draws
the one mark on the element's own edge. A sheet sets no `outline`.

## Rows, lists, menus, floats

| Primitive     | Write                                                                                                                                           | Attributes                                                                                                                                                                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List          | `<ul class="mac-list">`                                                                                                                         |                                                                                                                                                                                                                                                                             |
| Row           | `class="mac-list-row"` with `.mac-list-glyph`, `.mac-list-text` > `.mac-list-title`, `.mac-list-subtitle`                                       | `data-lines="2"`: a second line. `aria-selected="true"`, `data-current`, `disabled`.                                                                                                                                                                                        |
| Float         | `class="mac-float"`                                                                                                                             | `data-shape`: none (medium), `code` (small), `panel` (large). `data-height="modal"`: over the window. `data-focused`. It sets `--ground`.                                                                                                                                   |
| Menu          | `<div class="mac-float mac-menu" role="menu">` of `<button class="mac-list-row" role="menuitem">`                                               | A row's keys: `<span class="mac-menu-keys">` at its end. Groups: `<hr>`. A context menu is the system's (`main/shell/contextMenu.ts`), never this.                                                                                                                          |
| Checked row   | `<span class="mac-list-glyph mac-menu-check" aria-hidden="true">`, empty, first in a `role="menuitemcheckbox"`, `menuitemradio` or `option` row | `aria-checked="true"` on the row draws the check. No input, no glyph of the sheet's.                                                                                                                                                                                        |
| Twisty        | `<span class="mac-twisty" aria-hidden="true">`, empty, at the head of a row that opens                                                          | Open: `data-open` on it, or `open` on its `details` (it is in the `summary`), or `aria-expanded="true"` on its parent or on the `treeitem` of its row. `data-leaf`: a row of the same tree that does not open keeps the column. A `summary` that holds one draws no marker. |
| Resize handle | `class="mac-sash"` with `data-axis="row"` (the two sides side by side) or `"column"`, `role="separator"` where it takes the keys                | Empty at rest; under the pointer, pressed, `data-dragging` or focused by the keys: the grip (4 by 32, the accent) centred in it and the resize cursor. The site gives only its place and size (the pane gap, the Sidebar's gap, the subagent panes' sash).                  |
| Tooltip       | `title` on the element (the system's); in the Sidebar's view `data-tooltip` / `data-tooltip-lines`                                              | The drawn tooltip is one page (`shell/tooltip/`); only the Sidebar's view raises it today.                                                                                                                                                                                  |
| Empty         | `Empty`, `Waiting`, `Failure` from `shell/components/shell/SurfaceState`                                                                        | `.mac-empty`.                                                                                                                                                                                                                                                               |
| Dialog        | `Dialog` from `shell/components/shell/Dialog`                                                                                                   | `.mac-dialog`.                                                                                                                                                                                                                                                              |

### The dialog's abilities

`Dialog` is the only thing that draws `.mac-dialog`: a question mounts it
and adds no header, body or footer of its own.

- **Answers** (`answers`, `cancel.label`): at most two and a cancel, each
  named by its role: `default` (goes on; Return takes it), `alternative`,
  `destructive` (the error's fill, never Return's). With no `default`,
  Cancel is Return's. `unavailable` draws an answer disabled with the
  reason. The dialog does not take them in an order: `Answers`
  (`shell/components/shell/Answers.tsx`, `.mac-answers`) lays out any row of
  answers by role (destructive, alternative, Cancel, default) and, when
  they do not fit side by side, as a column at the surface's width (default
  on top, Cancel last). Another surface that asks draws its row with it.
- **An answer that can fail**: `onChoose` may return a promise. Its button is
  busy until it settles; a rejection worded for the person (`spokenFailure`)
  opens the dialog again with what was typed and says the failure in the
  note's place. Any other rejection is thrown on.
- **A field** (`field`): one line, where Return answers; or `multiline`,
  where Return is a newline and `field:submit` (⌘Return on the Mac,
  Ctrl+Enter off it) answers. `required`: nothing
  typed is no answer. `error`: what is wrong with what was typed, on the
  field (`aria-invalid`) and under it (`.mac-field-note[data-tone="error"]`).
  A question asked through `QuickPickRequestWire` gives it as
  `input.problem`.
- **`note` and `problem`**: one line above the buttons. The note is what is
  said while it can be answered; `problem` (why it cannot) takes its place.
- **Content** (`children`): the dialog's own rows, between the question and
  the buttons; `focus="content"` when they take the first focus.
  `size="wide"` for content wider than a sentence.

## Status, flag, place chip, item link, count

| Primitive  | Write                                                                   | Attributes                                                                                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spinner    | `<span class="mac-spinner" aria-hidden="true">`                         | 12, `--status-working`; in a button the button's ink. Named for a reader with `role="status"` and `aria-label`. The only thing that turns: a sheet has no `@keyframes` that rotates.                                                                         |
| Status     | `StatusMark` from `shell/components/StatusMark`                         | `status`: a `Status` (`working`, `background`, `asking`, `idle`, `done`, `failed`, `held`, `unseen`, `neglected`, `gate`, `unread`, `direct`, `checking`, `denied`, `interrupted`, `unknown`). `word`: a more exact word. `worded`: draw the word beside it. |
| …of a kind | `agentStatus(status, unread?)`, `taskStatus(kind)`, `workStatus(state)` | From the same module: an `AgentStatus`, a `TaskStateKind` or `"gate"`, a `WorkState` as a `Status`. `<StatusMark status={agentStatus(agent.status, agent.unread)} />`.                                                                                       |
| Flag       | `<span class="mac-flag">`                                               | `data-tone`: none, `warning`, `danger`. A fact beside a state, never a state.                                                                                                                                                                                |
| Place chip | `PlaceChip` from `shell/components/PlaceChip`                           | `kind`, `size="small"`, `status` (an Agent's), `onPress`, `closed`.                                                                                                                                                                                          |
| Item link  | `IssueItemLink`, `PullItemLink`, `ItemLink` from `shell/agents/ItemRow` | `.mac-item-link`.                                                                                                                                                                                                                                            |
| Count      | `Count` from `shell/motion`                                             | Only in the status bar (`shell/statusBar/StatusBar.tsx`), inside a `.mac-status-item`.                                                                                                                                                                       |
| Severity   | `<span class="mac-severity mac-severity-error">`                        | `-error`, `-warning`, `-info`, `-hint`: the codicon in its colour.                                                                                                                                                                                           |

## The guard's baseline

`shell/styles/designLanguage.test.ts` counts, per sheet, what a sheet
still holds against the language; `shell/styles/designLanguage.baseline.json`
is what is tolerated, one block per sheet:

| Kind       | What is counted                                                                       |
| ---------- | ------------------------------------------------------------------------------------- |
| `lines`    | a dashed line, `--line-strong`, a border wider than 2px, a `box-shadow` not a ring    |
| `heights`  | a `height`, `min-height` or `line-height` written out instead of a token              |
| `states`   | a `:hover`, `:active` or `:focus-visible` rule that sets a `background` or an outline |
| `sizes`    | a `font-size` that is not `var(--text-*)` (an `em`, a `%`, a sum)                     |
| `weights`  | a `font-weight` that is not `var(--weight-*)`                                         |
| `caps`     | `text-transform` other than `none`                                                    |
| `tracking` | `letter-spacing` other than `normal`                                                  |

A count is exact. Taking a fault out of a sheet fails the guard until that
sheet's number is lowered to what the failure says, in the same commit;
only your own sheet's block changes, and the test's logic is not touched.
A kind that reaches none is deleted from the block, and a block with no
kind left is deleted. No number is ever raised.

## Duplicates to remove

Each is a second implementation of a primitive above, still imported from
a file of another section. Its owner replaces the use with the primitive;
the duplicate and its rules are deleted when the last importer is gone.

| Duplicate                                                                                                        | Is            | Still used by                                                                                           |
| ---------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------- |
| `.tm-key`, `.devhub-extension-page-kbd`, a bare `kbd`                                                            | Keycap        | their own sheets                                                                                        |
| `.lsp-trace-badge`, `.devhub-extension-page-badge`, `.orchestrator-badge`                                        | Badge or flag | their own sheets                                                                                        |
| `.sf-check`, `.conversation-form-check`, `.devhub-extension-page-checkbox`, `.trust-review-box`, a bare checkbox | Checkbox      | their own sheets                                                                                        |
| `.smart-buttons-menu`, `.conversation-setting-menu`, `.web-menu-*`                                               | Menu          | `agents/SmartButtons.tsx`, the conversation, `web/phoneUi.tsx` (the phone's page keeps its touch sizes) |
