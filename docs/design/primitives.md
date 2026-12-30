# The primitives: one of each

What `docs/design-language.md` names once is implemented once. This note
says where: the name, what to import or which class to write, its
attributes, and nothing else. A surface draws these and never a control of
its own; a need this list does not meet goes to whoever owns the shared
layer (`shell/styles/tokens.css`, the `mac-*` classes in
`shell/styles/macos.css`, `shell/components/`), not into a sheet.

The design book (`docs/design/book/index.html`) shows each as the app draws
it.

Paths are under `apps/desktop/src/`. A large sheet (`macos.css`, `shell.css`,
`conversation.css`, `orchestrator.css`, `editor.css`) only imports its parts,
each beside what it dresses: their order there is the order they rule, a page
loads the sheet and never a part, and a rule is named here by the sheet.

## Controls

| Primitive         | Write                                                                                                                                                  | Attributes                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button            | `<button class="mac-button">`                                                                                                                          | `data-kind`: none (default, tonal), `primary`, `quiet`, `destructive`. `data-size="small"` is the chip. `disabled`; `aria-disabled="true"` where it must still take the pointer, for the reason in its tooltip. `data-busy` with `BusyGlyph` inside.                                                                                                                    |
| Busy button       | `BusyGlyph` from `shell/components/BusyGlyph` round the label or glyph                                                                                 | The button says `data-busy` while it works; its width does not change.                                                                                                                                                                                                                                                                                                  |
| Icon button       | `IconButton` from `shell/components/IconButton`, holding one `svg`; it alone writes `mac-icon-button`                                                  | In a bar as it is; `data-size="small"` in a row or a tab. On: `aria-pressed="true"` or `data-on`.                                                                                                                                                                                                                                                                       |
| Field             | `<input class="mac-field">`, `<textarea class="mac-field" data-size="panel">`; a box that is the field, `class="mac-field-box"` round a bare `<input>` | Error: `aria-invalid="true"` and a `<p class="mac-field-note" data-tone="error">` under it. `disabled`. `data-size="panel"`: the composer, a field of many lines.                                                                                                                                                                                                       |
| Select            | `<select class="mac-popup">`                                                                                                                           | The field with its chevron.                                                                                                                                                                                                                                                                                                                                             |
| Checkbox          | `<input type="checkbox" class="mac-checkbox">`                                                                                                         | `checked`, `disabled`. One of several that may each be on.                                                                                                                                                                                                                                                                                                              |
| Switch            | `<input type="checkbox" class="mac-switch" role="switch">`                                                                                             | `checked`. A setting that takes effect at once; it stands at its row's right.                                                                                                                                                                                                                                                                                           |
| Segmented control | `Segmented` from `shell/components/Segmented`                                                                                                          | The chosen one: `aria-checked="true"`, and nothing else (no `aria-pressed`).                                                                                                                                                                                                                                                                                            |
| Hit target        | `class="mac-hit"` on anything else pressed                                                                                                             | Hover, pressed, `aria-selected="true"` (selected), `data-current` (the selected one of the list with the keys), `data-on` (what it turns on is on: lit), `disabled`. In a tree, `aria-selected` and `data-current` sit on the `role="treeitem"` that holds the row and its children: the row is its first child and is drawn from it. Never restate a state in a sheet. |
| Keycap            | `<kbd class="mac-keycap">`                                                                                                                             | The keys as `displayKeys` says them. Where one may stand: `docs/design-language.md`, "Where a key is told".                                                                                                                                                                                                                                                             |
| Badge             | `<span class="mac-badge">`                                                                                                                             | `data-tone="attention"`: one that asks.                                                                                                                                                                                                                                                                                                                                 |

Words only a screen reader gets (a button's "Copied", a surface's title)
are `class="mac-sr-only"`; a sheet writes no clipped 1px box of its own.

Focus is no class: the global `:focus-visible` rule (`tokens.css`) draws
the one mark on the element's own edge. A sheet sets no `outline`.

## Rows, lists, menus, floats

| Primitive     | Write                                                                                                                                                                                          | Attributes                                                                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List          | `<ul class="mac-list">`                                                                                                                                                                        |                                                                                                                                                                                                                                                                             |
| Row           | `class="mac-list-row"` with `.mac-list-glyph`, `.mac-list-text` > `.mac-list-title`, `.mac-list-subtitle`                                                                                      | `data-lines="2"`: a second line. `aria-selected="true"`, `data-current`, `disabled`.                                                                                                                                                                                        |
| Option list   | `OptionList` and `optionKey` from `shell/components/OptionList`                                                                                                                                | What an input offers, everywhere but in the Editor's inputs (`docs/design-language.md`, "Completion menu and its details"). The input keeps the keyboard and the highlight; the site gives the list its place (a `.mac-float` over the field, a column).                    |
| Float         | `class="mac-float"`                                                                                                                                                                            | `data-shape`: none (medium), `code` (small), `panel` (large). `data-height="modal"`: over the window. `data-focused`. `data-over="control"`: in a pane, over the control it opened from, which hands over its width. It sets `--ground`.                                    |
| Menu          | `<div class="mac-float mac-menu" role="menu">` of `<button class="mac-list-row" role="menuitem">`                                                                                              | Groups: `<hr>`. A context menu is the system's (`main/shell/contextMenu.ts`), never this.                                                                                                                                                                                   |
| Checked row   | `<span class="mac-list-glyph mac-menu-check" aria-hidden="true">`, empty, first in a `role="menuitemcheckbox"`, `menuitemradio` or `option` row                                                | `aria-checked="true"` on the row draws the check. No input, no glyph of the sheet's.                                                                                                                                                                                        |
| Twisty        | `<span class="mac-twisty" aria-hidden="true">`, empty, at the head of a row that opens                                                                                                         | Open: `data-open` on it, or `open` on its `details` (it is in the `summary`), or `aria-expanded="true"` on its parent or on the `treeitem` of its row. `data-leaf`: a row of the same tree that does not open keeps the column. A `summary` that holds one draws no marker. |
| Inner tab     | In a `<div class="mac-inner-tabs" role="tablist">`: `<div class="mac-inner-tab">` of `<button class="mac-inner-tab-name" role="tab">` and its close, an icon button with `mac-inner-tab-close` | A tab inside a page, a primitive of its own and not the strip's tab made small. `data-current`: the one shown. `data-leaving`: on its way out. A row of them in groups: `.mac-inner-tabs-group` with `data-group`, its `.mac-inner-tabs-chip`.                              |
| Resize handle | `class="mac-sash"` with `data-axis="row"` (the two sides side by side) or `"column"`, `role="separator"` where it takes the keys                                                               | Empty at rest; under the pointer, pressed, `data-dragging` or focused by the keys: the grip centred in it and the resize cursor. The site gives only its place and size (the pane gap, the Sidebar's gap, the subagent panes' sash).                                        |
| Tooltip       | `title` on the element (the system's); in the Sidebar `data-tooltip` / `data-tooltip-lines`                                                                                                    | The drawn tooltip is one component (`shell/tooltip/`); only the Sidebar raises it.                                                                                                                                                                                          |
| Empty         | `Empty`, `Failure` from `shell/components/shell/SurfaceState`                                                                                                                                  | `.mac-empty`.                                                                                                                                                                                                                                                               |
| Wait          | `Waiting` from `shell/components/shell/SurfaceState`; `line` beside other words                                                                                                                | The one wait (`docs/design-language.md`, "The wait"): `.mac-wait`, held back by `--wait-after`. `atOnce` only where the document has nothing else to show. No surface draws a spinner, or a delay, of its own for a wait.                                                   |
| Dialog        | `Dialog` from `shell/components/shell/Dialog`                                                                                                                                                  | `.mac-dialog`.                                                                                                                                                                                                                                                              |
| Panel         | `Panel` from `shell/components/shell/Panel`                                                                                                                                                    | Read or acted on, then closed: no question, no scrim. `labelledBy`, `describedBy`, `anchor` (the control it hangs from), its own `onKeyDown`; Escape and a press outside are its own.                                                                                       |

### The dialog's abilities

`Dialog` is the only thing that draws `.mac-dialog`: a question mounts it
and adds no header, body or footer of its own.

- **Answers** (`answers`, `cancel.label`): each named by its role, `default`,
  `alternative` or `destructive`. `unavailable` draws one disabled with the
  reason. The dialog does not take them in an order: `AnswerRow`
  (`shell/components/shell/Answers.tsx`, `.mac-answers`) lays out any row of
  answers, here and on every other surface that asks
  (`docs/design-language.md`, "The order of answers").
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

## A page's toolbar, progress and cards

A page drawn by data (`editor/page/extensionPage/`) and an extension's web
frame both draw these.

- **Toolbar**: `<div class="mac-toolbar" role="toolbar">` of quiet buttons,
  selects and `<span class="mac-toolbar-text">`. It wraps.
- **Progress**: `<div class="mac-progress" role="progressbar">` holding
  `.mac-progress-bar`, its width the share done; `data-indeterminate` when
  that is not known.
- **Card in the flow**: `mac-card` on what stands in the flow as a thing of its
  own (a question in a conversation, a comment between lines): the ring, the
  corner and the padding.
- **An icon by name**: `<span class="mac-icon" data-icon="…">`, the codicon's
  character.

An extension's web frame has the primitives of `frameParts/names.ts` as
`dh-*` (`docs/extensions.md`, "The UI parts"): a rule of one of them that
names a class not listed there does not reach a frame.

## Status, flag, place chip, item link, count

| Primitive  | Write                                                                   | Attributes                                                                                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spinner    | `<span class="mac-spinner" aria-hidden="true">`                         | `--status-working`; in a button the button's ink. Named for a reader with `role="status"` and `aria-label`. The only thing that turns: a sheet has no `@keyframes` that rotates.                                                                             |
| Status     | `StatusMark` from `shell/components/StatusMark`                         | `status`: a `Status` (`working`, `background`, `asking`, `idle`, `done`, `failed`, `held`, `unseen`, `neglected`, `gate`, `unread`, `direct`, `checking`, `denied`, `interrupted`, `unknown`). `word`: a more exact word. `worded`: draw the word beside it. |
| …of a kind | `agentStatus(status, unread?)`, `taskStatus(kind)`, `workStatus(state)` | From the same module: an `AgentStatus`, a `TaskStateKind` or `"gate"`, a `WorkState` as a `Status`. `<StatusMark status={agentStatus(agent.status, agent.unread)} />`.                                                                                       |
| Flag       | `<span class="mac-flag">`                                               | `data-tone`: none, `warning`, `danger`. A fact beside a state, never a state.                                                                                                                                                                                |
| Place chip | `PlaceChip` from `shell/components/PlaceChip`                           | `kind`, `size="small"`, `status` (an Agent's), `onPress`, `closed`.                                                                                                                                                                                          |
| Item link  | `IssueItemLink`, `PullItemLink`, `ItemLink` from `shell/agents/ItemRow` | `.mac-item-link`.                                                                                                                                                                                                                                            |
| Count      | `Count` from `shell/motion`                                             | Only in the status bar (`shell/statusBar/StatusBar.tsx`), inside a `.status-bar-item`.                                                                                                                                                                       |
| Severity   | `<span class="mac-severity mac-severity-error">`                        | `-error`, `-warning`, `-info`, `-hint`: the codicon in its colour.                                                                                                                                                                                           |

## What a sheet may not hold

`shell/styles/designLanguage.test.ts` reads every sheet and fails on the first
of these, naming the sheet and what it holds (`macos.css`, the primitives' own,
may hold the first and the third):

| Kind       | What it is                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| `lines`    | a dashed line, `--line-strong`, a border wider than 2px, a `box-shadow` that is neither an elevation nor a ring |
| `heights`  | a `height`, `min-height` or `line-height` written out instead of a token                                        |
| `states`   | a `:hover`, `:active` or `:focus-visible` rule that sets a `background` or an outline                           |
| `sizes`    | a `font-size` that is not `var(--text-*)` (an `em`, a `%`, a sum)                                               |
| `weights`  | a `font-weight` that is not `var(--weight-*)`                                                                   |
| `caps`     | `text-transform` other than `none`                                                                              |
| `tracking` | `letter-spacing` other than `normal`                                                                            |

A line the language names for one role is named in the guard with the
sheet that draws it, and nowhere else.

## What has no primitive yet

`shell/styles/controls.test.ts` reads every `button`, `input`, `textarea`
and `select` the window, its other windows and the phone's page write. Each
has a primitive's class, or stands in a `.mac-field-box` as its bare input,
or is one of the few the test lists by file: a link in a sentence, a node of
the plan, a picture that opens. A count there is exact and only goes down. A
new control is a primitive's; what no primitive draws is a new primitive or a
change to one, here, never a rule of the sheet's own.
