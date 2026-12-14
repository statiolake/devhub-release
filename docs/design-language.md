# The design language

One language for every surface DevHub draws: the Sidebar and title bar,
an Agent's conversation, Settings, pickers and sheets, dialogs, notices,
menus, the status bar, the Editor and its floats, terminal and browser
chrome. The person's words:

> デザインが全くモダンではない。そもそも、設定画面・会話・エディタ・ダイアログ・
> などなど 全体に共通するデザイン言語を設計して、それに添わせてください。VSCodeを見てほしい。
>
> デザインセンスはatomが結構いいので、参考に。
>
> atomの好きなところはカラーテーマってよりウィジェットの表現とか。特に補完ウィンドウはいいね。

So: **VS Code for structure and completeness** (which surfaces exist, the
roles a token names, the suggest widget and its details panel, the hover's
sections, the status bar's item model, inline diagnostics), **Atom for
how a widget is drawn** — not its colours: DevHub's colours stay its
themes' (below). From Atom: the anatomy and proportions of a widget (the
completion row above all: a tinted kind badge, the label with its matched
characters emphasised, a dim right label, roomy rows, a soft rounded box),
generous and even padding, quiet secondary text, a quiet selected row,
severity as small coloured marks, one type scale. Where the two disagree,
Atom's restraint wins unless it costs legibility; WCAG AA is a test, not a preference
(`shell/styles/designLanguage.test.ts`). Neither is copied: no branding,
no pixel clone; values are taken where a reference argues for them, and
said below.

It is written once:

| What                                                                                 | Where                                                                               |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| The tokens (colour roles, type, spacing, radii, elevation, icons, motion)            | `apps/desktop/src/shell/styles/tokens.css`                                          |
| The theme's anchors the tokens are written over                                      | `model/themes/theme.ts` `shellPaletteOfTheme` → `ipc/palette.ts` `paletteVariables` |
| The primitives every surface composes                                                | `apps/desktop/src/shell/styles/macos.css` (`.mac-*`)                                |
| The Editor's view colours that are not UI (caret, matches, a diff's grounds, syntax) | `model/themes/monacoTheme.ts`, `editorRoles.ts` (`docs/themes.md`)                  |
| Motion                                                                               | `docs/motion.md`, and its durations and easings in `tokens.css`                     |

No surface writes a colour, a type size, a spacing, a radius or a duration
of its own. A family moved onto the language is held to that by
`designLanguage.test.ts` ("a migrated family keeps to the tokens"); the
list there grows as each family is migrated (below).

## Colour

A theme is a terminal palette (`docs/themes.md`). DevHub derives **ten
anchors** from it and writes everything else as a relation to them, so a
theme, light or dark, and Increase Contrast reach every token:

| Anchor                                           | Role                                                                  | From the theme                                   |
| ------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------ |
| `--surface`                                      | the ground content is read on (the editor, a transcript)              | the background                                   |
| `--chrome` / `--canvas`                          | the frame around it: Sidebar, title band, tab strip, status bar       | the background moved 0.03 in OKLCH lightness     |
| `--primary`                                      | the ink; every secondary ink, line and wash is it at a strength       | the foreground                                   |
| `--accent`, `--accent-ink`                       | focus, the selected row, links, a primary button; what is drawn on it | blue, at 4.5:1                                   |
| `--severity-error`, `-warning`, `-info`, `-hint` | the four severities                                                   | red, yellow, blue and the comment colour, at 5:1 |

**Layers of one hue** (the shape of Atom's `level-1/2/3`, not its values:
the base, a step darker for the frame, a step lighter for what is raised):
`--canvas`/`--chrome` (the frame, one step darker), `--surface` (the
ground), `--raised` (+7% toward white: a float, a card), `--sunken` (a
well). Never a second hue for a surface.

**Ink at strengths**, never a grey literal: `--primary`, `--secondary`
(66%: the weakest that reads at 4.5:1 on the surface and the chrome in
DevHub's own themes), `--tertiary` (30%, for
marks, never for text that must be read).

**Soft edges** (as Atom's widgets: an edge is the ink faintly, never a
contrasting line): `--line` (14%), `--line-soft` (8%),
`--line-strong` (26%), each one `--hairline` (1px) wide. A raised surface
is set off by its shadow ring and a soft shadow (`--elevation-*`,
`--float-shadow`), not by a heavier border.

**Washes** for hover and press: `--wash` (6%), `--wash-strong` (12%)
(the steps of Atom's status bar and VS Code's list hover).

**Selection**: the selected row of every list a person picks from — the
completion menu, a picker, a sheet's list, the LSP trace — is one token,
`--select-wash` (the accent at 18%) under the ink, as Atom's select list
and autocomplete draw it; the matched characters stay semibold in the
accent on every row. A source-list selection (the Sidebar) is a neutral
`--selection`.

### Severity

One error is one red everywhere: a squiggle, a gutter sign, an inline
diagnostic, a failed tool, a notice, a destructive button
(`--severity-error` replaced the old `--danger`). Each severity has:

- its colour, `--severity-<s>` (5:1 on the surface, so 4.5:1 on its wash);
- its wash, `--severity-<s>-wash` (8%: the faint ground of an inline
  diagnostic, a badge);
- its icon, `.mac-severity .mac-severity-<s>`: a codicon (error ⊗,
  warning ⚠, info ⓘ, hint 💡) in the severity's colour. Never a letter, a
  box or a word in the place of the mark (Atom's linter: small coloured
  dots; VS Code: the codicons).

The Editor's squiggles are Monaco's in the same roles (`editorRoles`):
wavy for an error and a warning, three dots under the start for a hint
(VS Code). A diagnostic tagged `Unnecessary` fades its range and one
tagged `Deprecated` is struck through.

## Type

Two roles, one scale.

- **UI** (`--font-ui`, the system font): everything DevHub says — labels,
  rows, buttons, prose in a hover, an inline diagnostic, the status bar.
- **Code** (`--font-mono`): text the person wrote or that keeps its
  columns — buffer text, a completion's label, a code block, a path in a
  diff, command output. On the Editor's surfaces it is the Editor's font
  (`.devhub-editor-page` sets `--font-mono` to it); elsewhere the
  terminal's. Every code-role rule sets `text-autospace: no-autospace`.

| Token            | Size | For                                               |
| ---------------- | ---- | ------------------------------------------------- |
| `--text-micro`   | 9px  | a count on an icon's corner (the Sidebar's rail)  |
| `--text-caption` | 11px | a badge, a section header, a keyboard hint        |
| `--text-small`   | 12px | secondary text, the status bar, code inside prose |
| `--text-body`    | 13px | the UI's text (the macOS control size)            |
| `--text-title`   | 15px | a dialog's or a page's title                      |
| `--text-heading` | 20px | a page's heading                                  |

The phone's page (`web.css`) is set on the same scale, plus the touch
screen's own two: `--text-touch` (16px: what a finger presses in a list or
types into — under 16px a phone's browser zooms in as a field is focused)
and `--text-touch-title` (17px: the bar's heading, a sheet's question, a
phone's own title size). A finger's target is `--touch-target` (44px).

Weights: `--weight-regular`, `--weight-medium`, `--weight-semibold`.
Nothing is set between two steps (the audit found 14 sizes, from 9px to
18px, with halves).

## Space, shape, elevation, icons

- **Spacing**: `--space-1` … `--space-8`, 4px steps; a hairline (1px) and
  a half step (2px) are the only lengths written out. Atom's
  `component-padding` (10px) and VS Code's 4/8px rhythm meet at
  `--space-2`/`--space-3`: rows and fields are padded `--space-1`
  `--space-2`/`--space-3`, generous and the same everywhere.
- **Radii, by what the shape is**: `--radius-tag` (3px: a badge, a
  keycap, an inline diagnostic's ground — Atom's component radius),
  `--float-radius` (4px: a float over code — between Atom's 3 and VS
  Code's 6, so it sits flush on a line), `--radius-row` /
  `--radius-control` (6px), `--radius-panel` (10px), `--radius-card`
  (12px), `--radius-pill`.
- **Elevation**: `--elevation-0` … `-3` (in the flow, resting, floating,
  popover) and `--float-shadow` for a float over a grid of cells or code:
  close and grounded, never a stack of paper.
- **Icons**: codicons, the copy Monaco ships (the window's entry,
  `shell/main.tsx`, and the Editor's load its font; the licence below), at `--icon-size` (16px) in rows and bars and
  `--icon-size-small` (14px) in dense marks, in `currentcolor`. DevHub's
  own marks for what is DevHub's (the Sidebar's, `sidebar/icons.tsx`) and
  GitHub's Octicons for GitHub's states stay as they are.
- **Motion**: `docs/motion.md`; only its tokens (`--motion-*`, `--ease-*`).

## Primitives

What every surface composes; each is one class (or one component) in one
place. A second widget for the same thing is a defect (CLAUDE.md).

| Primitive                 | Implementation                                        | Used by                                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Float (popover over code) | `.mac-float`, `.mac-float-section`, `.mac-float-code` | the hover and every Editor float; Monaco's suggest widget, its details and signature help draw from the same tokens (`editor.css` maps Monaco's `--vscode-*` onto them) |
| Severity icon             | `.mac-severity .mac-severity-<s>`                     | gutter signs, inline diagnostics, the status bar's counts                                                                                                               |
| Status item               | `.mac-status-item` (+ `.mac-icon-*`)                  | the Editor's status bar                                                                                                                                                 |
| List row                  | `.mac-list-row`                                       | the one picker and every sheet's list                                                                                                                                   |
| Button, icon button       | `.mac-button`, `.mac-icon-button`                     | dialogs, sheets, Settings                                                                                                                                               |
| Text field, popup         | `.mac-field`, `.mac-popup`                            | sheets, Settings                                                                                                                                                        |
| Switch                    | `.mac-switch`                                         | Settings                                                                                                                                                                |
| Sheet, scrim              | `.mac-sheet`, `.mac-scrim`                            | dialogs                                                                                                                                                                 |
| Notice                    | `.toast` (`toast.css`)                                | notices                                                                                                                                                                 |
| Keyboard hint             | `kbd` in `.chord-help-keys`                           | the chord help                                                                                                                                                          |
| Empty state               | `.mac-empty`                                          | lists with nothing                                                                                                                                                      |

### Float

A hover, a signature, a diagnostic's float, the completion menu and its
details: `--material-float` on a `--line` hairline, `--float-radius`,
`--float-shadow`. Content is split into **sections** set apart by a
`--line-soft` hairline across the float (VS Code's hover): a signature the
float opens with, and each thematic break. Prose is the UI role at
`--text-body`, line height 1.5; code is the code role at `--text-small`,
coloured by the Editor's own tokenizers, wrapping at words. A float is as
wide as its content, measured from its fractional layout size, up to
500×250, then it scrolls.

### Completion menu and its details panel

One rule for every source (an LSP item, a command, a setting, a value),
in the Editor and on the command line alike. The row is Atom's
autocomplete row (`autocomplete-plus`, `styles/autocomplete.less`):

- **the kind** as a small square badge (`--radius-tag`) tinted with the
  kind's own colour at 18% and its codicon in that colour; the colour is
  the one the buffer gives what the kind names (a function's is the
  functions' colour: `monacoTheme.ts` `KIND_SCOPES`);
- **the label in the code role**, the typed characters emphasised
  (semibold, in the accent);
- **a short detail** (a key, a value, a type) dim at the row's right, as
  wide as it is up to two fifths of the row: the label gives way first,
  since the panel says it too. A detail that every row would say alike
  (where a command belongs) is not a column: it is noise there, and the
  panel's;
- **roomy rows**: 1.8em of the font (`options.ts` `fontOptions`; Atom's
  are 2em);
- a soft rounded box (`--float-radius`, a hairline, `--float-shadow`);
- the **selected row a quiet wash** of the accent under the ink, not a
  fill; its kind keeps its colour (Monaco paints the focused row's icons
  one colour, so `editor.css` restates Monaco's own kind rules for that
  row, and `designLanguage.test.ts` holds the two lists equal).

What a source puts in the row's right column and in the panel is the
declaration's, never a second text:

- **a command**: its first key in effect (the binding table's) at the
  right, else nothing; beside the menu its usage as code
  (`commandLine.ts` `helpUsage`), then what it does, where it belongs and
  its keys (`helpMarkdown`). Every built-in command declares what it does:
  DevHub's in their declarations, the Editor's ex commands in their
  `defineEx` (`title`, required; `registry.test.ts` holds none untitled),
  a person's own in `commands.register`'s `title` (`CommandOptions`);
- **a setting**: its value in effect at the right; beside the menu its key
  as code, its description, then as code its type, its default, and the
  value in effect with where it comes from (`settingCommands.ts`
  `settingMarkdown`);
- **an LSP item**: the server's `detail` as the code line, its
  documentation under it.

The row's right column and the panel's code line are two fields
(`languageFeatures.ts` `CompletionItem.labelDescription` and `detail`, as
LSP's `labelDetails.description` and `detail`), so a key at the right is
never the panel's heading.

The **details panel** is one component for every source, beside the menu
on its right, falling to the left or below only where there is no room
(the person's placement, and VS Code's; Atom attaches it under the list):

- **its anatomy**: the signature in the code role at `--text-small`, in
  the ink; a `--line-soft` hairline; the description as the hover's
  Markdown (prose in the UI role at `--text-body`, line height 1.5, code
  in the code role); a setting's facts as a code block. Each part is
  padded `--space-2` by `--space-3`;
- **its size**: as wide as its widest line, from 240 to 440 and never
  wider than the room beside the menu; as tall as its text at that width,
  never shorter than the menu beside it; a line is never cut, at the side
  or the foot, until the panel reaches the room there is, then it scrolls
  (`monaco/load.ts` `fitDetails`; Monaco keeps it 330 wide and measures
  it before its Markdown is laid out).

### Status bar and the message line

A command's result or message is **the message line**: Vim's last line,
drawn as a float just over the status bar's left end (the window's
`--z-popover` layer, the float's material and shadow, one line cut with an
ellipsis), that fades after `--message-linger`; the next message replaces
it, and an error is DevHub's notice instead. It is never a status item: the
bar holds no sentence.

A calm row of short items, evenly spaced (Atom's status bar: half a
component's padding each side, a 16px icon a quarter em from its word, a
wash under the pointer). Each item is **an icon and a word or a count**; a state is its
icon and tone, never a sentence. Details are the item's tooltip and what
pressing it opens — a command, so the keys and the `devhub` CLI reach the
same by name (`:lsp info`, `:diagnostics`, or the palette command an
extension's server declares as `statusCommand`). Language servers: one
item a server (its name and state icon), or one `言語サーバー N` item for
more than two without a command of their own; their reasons and
capabilities are never in the bar.

### Inline diagnostics

The worst severity's icon and the message's first line in the severity's
colour, on its wash, rounded `--radius-tag`, in the UI role at
`--text-small`, well clear of the code (`--space-6` + `--space-2`), then
`+N` for the others on the line (VS Code's inline rendering, Error Lens's
tint). It is **one row and never wraps with the line**: the chips are drawn
in a layer over the text's area (`markers.ts` `InlineDiagnostics`), after
the line's last character, each cut with an ellipsis at the area's right
edge, so a long message never pushes the code or the layout (Monaco's
injected text would wrap with the line).

### Controls

Atom's widget craft on VS Code's structure:

- **a button** is `--control-height` tall (24px, roomier than AppKit's 22) with `--space-3` each side, `--radius-control`, a hairline; the
  default one the accent's fill, a destructive one the error's with
  `--ink-on-strong`;
- **a field** has the same height; with the keyboard its edge, and only
  its edge, takes the accent (`--focus-edge`): Atom's focused mini editor
  without its glow, which the token layer already declined (a quiet
  hairline says which field has the keyboard);
- **a switch's thumb** is `--thumb`, its shadow the float's near shadow;
- **a badge** is a pill in `--text-caption` semibold; a count on an
  icon's corner (the Sidebar's rail) is `--text-micro`;
- **an icon button** is a 20px square with no edge, its glyph a stroked
  line drawing at `--icon-size-small` in `--secondary`; a wash under the
  pointer, a stronger one pressed;
- **a notice**: see "Shell widgets" below;
- **a tooltip** is the float: `--text-caption`, `--space-1` by
  `--space-2`, `--radius-control`.

What DevHub draws over a web page (the Agent's cursor and boxes, a pin)
takes the `--over-page-*` set, the same in both appearances, since the
page under it is the site's.

### The tab strip

One tab strip for everything that has tabs (the Editor's tab pages now;
the layout tree's tabs, `docs/decisions/layout.md`, when it draws them —
the tmux window strip and chooser are not restyled, they are deleted
there). Its anatomy is the Editor's (`editor.css` `.devhub-editor-tabs`),
the one implementation the layout tree takes over rather than a second:

- a row on `--chrome` with a hairline under it, each tab divided from
  the next by a hairline;
- a tab: an icon, the label in the UI role at `--text-body`, a dim
  detail (`--text-small`, the folder) when two labels collide, and a close
  button that is a modified dot until hovered or current (VS Code);
- the current tab on `--surface`, open into what it shows (no hairline
  under it), its label in the ink; the others in `--secondary`, a faint
  wash under the pointer (Atom's tabs);
- a drag fades the tab and shows where it lands with a 2px accent edge;
- flat, no radius: the current tab is told by its ground.

### Shell widgets

Each widget's anatomy: its parts in order, their type, its spacing and its
states. A row's parts sit on one centre line; the weight steps down from
what the row is (the ink, `--text-body`) to what is said about it
(`--secondary`, `--text-small`) to its hints (`--tertiary`, keys).

- **A notice** (`toast.css`, `ToastStack.tsx`; VS Code's notification on
  Atom's card): a raised panel (`--raised`, a hairline, `--radius-panel`,
  `--shadow-raised`) padded `--space-3`, in a grid of three rows. First the
  mark (the severity's codicon on its wash in a 20px rounded square: Atom's
  notification icon, the completion menu's kind badge), the summary at
  `--text-body` `--weight-medium` on the mark's line, and the close icon
  button at the end; then the detail in `--secondary` `--text-small` under
  the summary; then, when there are any, the actions on a row of their own
  at the foot ending at the right, `--space-2` apart: the notice's own
  answer the default button, the others and a failure's "コピー" the
  ordinary button. The summary has the whole width; buttons never squeeze it. A
  failure's edge takes the error's colour at 38%; nothing else is tinted.
  The words select as text.
- **A picker row** (`macos.css` `.mac-list-row`, `Picker.tsx`; Atom's
  select list in VS Code's quick pick): at least 30px, padded `--space-1`
  by `--space-3`, `--radius-row`. The glyph first in its own
  `--icon-size` column, the glyph itself at `--icon-size-small` in the
  accent — and where the row stands for something the Sidebar shows, the
  mark that Sidebar row leads with (Scratch's terminal, a Workspace's
  folder or host, an Agent's status mark); then the label at `--text-body`
  with the characters the query matched marked, and under it the detail
  (a path cut in its head, a Workspace) as a caption (`--text-caption`,
  `--secondary`); at the end the accessory, a caption with tabular
  figures. A wash under the pointer, the selection `--select-wash` (one
  rule for every list a person picks from), an unavailable row's label in
  `--secondary` with its reason as the detail.
- **The title bar** (`shell.css` `.title-bar*`): the window's lights, then
  the Sidebar, Back and Forward; the window's name centred in the room
  between, `--text-body` semibold in the ink, cut with an ellipsis in its
  head first; then the bell, Keep awake and the right area's button. Each
  control is the icon button at the bar's size (`--titlebar-control-size`,
  its glyph at `--icon-size`, `--secondary`, `--radius-control`): a wash
  under the pointer, a stronger one pressed, disabled in
  `--disabled-ink`. A control that is on (Keep awake, the bell with
  something unseen) is lit with the selection's wash (`--select-wash`) and
  the accent, its word or count at `--text-caption` beside the glyph,
  `--space-1` from it.
- **A Sidebar row** (`shell.css` `.sidebar-row`, `--row-height` by
  density): the leading glyph on its own column (`--sidebar-glyph-width`,
  in `--row-glyph-ink`), the label on the label column
  (`--sidebar-text-inset`) at `--text-body` — a Workspace's
  `--weight-medium`, the selected or unread one's `--weight-semibold` —
  then, on the same line, the marks (status, Issue and pull request) and
  the row's actions; a second line (the branch, a note) at
  `--text-caption` in `--tertiary`, under the label and running under the
  marks. The row is a source list's: a wash under the pointer, the
  selection a neutral fill (`--selection`, weaker when the window is not
  key), `--radius-row`. Its actions are icon buttons, shown on hover or
  with the keyboard, never because the row is selected. The section's two
  actions (assign an Issue, open a Workspace) are icon buttons standing in
  the air between Scratch and the Workspaces. With nothing open, one quiet
  sentence on the label column (`--tertiary`, `--text-small`).
- **A tooltip** (`tooltipPage.css`; the Orchestrator's cards are the same
  box): the float — `--material-float` on a `--line` hairline,
  `--radius-control`, the Orchestrator's cards with `--float-shadow`; the
  tooltip none, since its page is exactly its box and a shadow would fill
  the corners the radius cuts away — sized by its text up to 480 wide,
  padded `--space-1` by `--space-2`, at `--text-caption`. Its first line is
  the name at `--text-small` semibold; each fact under it has its mark in a
  column ahead of its text, in the colour of what it stands for.
- **Settings** (`settings.css`): a `hiddenInset` window, its tabs on
  `--chrome` under the lights (`--inset-lights-clearance`), each tab a glyph
  over its word at `--text-caption`, a wash under the pointer, the
  selection's fill when chosen with its glyph in the accent. A form is one
  centred column of boxes (`--surface`, a hairline, `--radius-panel`)
  under section headings at `--text-caption` semibold, upper case, in
  `--secondary`; each row a label on the label column and its control. A
  badge is the one badge (a pill at `--text-caption` semibold); a problem
  with the file is a strip on its severity's wash.
- **The phone's page** (`web.css`): the desktop's widgets at a touch
  screen's edges. The bar is `--chrome` with a hairline under it, its
  heading at `--text-touch-title` semibold over a `--secondary` line, its
  controls icon buttons a `--touch-target` round. A menu or a question is a
  sheet from the bottom edge: the float (`--material-float`,
  `--float-shadow`, `--radius-card` at its top corners) over `--scrim-strong`,
  its rows `--touch-target` tall at `--text-touch`, `--radius-row`, pressed
  the strong wash (a touch has no hover); its section headers the
  desktop's, at `--text-small` semibold in `--secondary`. A failure or a
  notice from the desktop is the notice's float at the bottom or under the
  bar.
- **An extension's page** (`extensionPage/page.css`): VS Code's view
  structure on the tokens alone. A list row is 22px with a twisty, the
  description in `--secondary` and a badge pill; its states are every
  list's — the wash under the pointer, the neutral selection
  (`--selection-inactive`), and the accent's wash (`--select-wash`) while
  the page has the keys; never a ring. A sticky section heading lays the
  same washes on the page's ground. Buttons, fields, keys and code blocks
  are the primitives' (the borderless button, the field with its edge in
  the accent on focus, the keyboard hint, the recess).

Every custom property a migrated sheet reads is declared somewhere
(`designLanguage.test.ts`): a name nothing declares draws nothing and
fails silently, so the guard holds it.

## Extensions

What an extension draws in its own frame is its own (CLAUDE.md). An
extension frame is given the anchors as `--devhub-<name>` CSS variables,
the four severities included (`framesProtocol.ts` `withFrameScript`,
`docs/editor-extensions.md` "The frame script"), so it can blend in; an
extension page DevHub draws (`editor/page/extensionPage`) is drawn on the
tokens directly (its `--devhub-page-*` layer is gone). A status item an extension's server
contributes is the one status item (`ServerStatus`: tone as its icon,
`text` and `detail` its tooltip; its manifest's `statusCommand` run when
pressed).

## Migration

The audit before this language (the stylesheets under `apps/desktop/src`):
two token systems (the shell's `tokens.css` and the Editor's 30
`--devhub-editor-*` properties computed in `monacoTheme.ts`, the same
roles derived twice), 14 font sizes (9 to 18px with half steps; 70 at
11px, 50 at 12px), 10 radii, 34 raw box-shadows, about 1,800 px literals
and 100 raw colours across 34 files, and a third layer for extension
pages (`--devhub-page-*`).

| Family                                                                                                                                                                                                                                                                                                 | State                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| A. The Editor: floats, diagnostics (signs, inline, tags), completion and its details, the status bar, the command line's look, output buffers, the LSP trace, the tab strip, titles, the file tree, the pickers' Editor parts (`editor.css`, `view.css`)                                               | migrated; guarded                                                                                          |
| B. Shell: pickers and sheets, dialogs, notices, Sidebar, title bar, tooltips, the right area's chrome (`macos.css`, `shell.css`, `toast.css`, `reorder.css`, `side.css`, `sidebarPage.css`, `tooltipPage.css`, `picker.css`, `completionMenu.css`, `document.css`); context menus are the system's own | migrated; guarded                                                                                          |
| C. Agent conversation and the Orchestrator (`conversation.css`, `smartButtons.css`, `orchestrator.css`, `agentsPage.css`)                                                                                                                                                                              | migrated; guarded                                                                                          |
| D. Settings (`settings.css`)                                                                                                                                                                                                                                                                           | migrated; guarded                                                                                          |
| E. Terminal and browser chrome, extension pages (`terminal/control/*.css`, `web.css`, `extensionPage/page.css`)                                                                                                                                                                                        | migrated; guarded (the `--devhub-page-*` layer removed); the tmux surfaces are to be deleted, not restyled |

## References

- VS Code (MIT, github.com/microsoft/vscode): the workbench colour
  registry's roles (`editorWidget.*`, `editorSuggestWidget.*`,
  `editorHoverWidget.*`, `list.*`, `statusBarItem.*`), the hover's sections
  and 500px limit, the suggest widget's details panel and its placement,
  inline diagnostics and the unnecessary/deprecated rendering, the
  status bar's item model (an icon and text, a tooltip, a command).
- Codicons (github.com/microsoft/vscode-codicons; icons CC-BY-4.0, code
  MIT), as shipped inside `monaco-editor`
  (`distribution/licenses/Codicons-CC-BY-4.0.txt`).
- Atom (MIT, github.com/atom/atom), for how widgets are drawn, not for
  colour: autocomplete-plus (github.com/atom/autocomplete-plus,
  `styles/autocomplete.less`, `lib/suggestion-list-element.js`: 2em rows,
  a kind icon on its own colour at 20%, bold matched characters, a 0.9em
  dim right label, a quiet description area); One Dark/One Light UI's
  widgets (`packages/one-dark-ui/styles/*.less`: `component-padding` 10px,
  `component-border-radius` 3px, subtle text; `status-bar.less`: items
  half a padding apart, hover and press washes, 16px icons).
