# References for the design language

What `docs/design-language.md` takes from established guidelines, and where
DevHub applies each rule. Sources marked **read** were fetched from GitHub
for this work (2026-12-14); sources marked **from memory** could not be
fetched from here (their sites are not reachable from the build machine)
and are cited from knowledge of them, to be checked against the source
before any number is relied on.

Nothing is copied: no branding, no pixel clone. A value is taken where a
reference argues for it, and the argument is given.

## VS Code UX Guidelines — read

`microsoft/vscode-docs`, `api/ux-guidelines/` (overview, activity-bar,
sidebars, panel, status-bar, editor-actions, quick-picks, notifications,
command-palette, context-menus, views, webviews).

| Rule taken                                                                                                                                                                           | Where in DevHub                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| The interface is **containers and items**: a few large regions, each rendering items of one kind. Guidelines are written per container and per item, then for how they fit together. | The shape of the language itself: regions (title bar, Sidebar, strip, body), components, then composition rules.                                 |
| Status bar: an item is short text with at most one icon; icons only for clear metaphors; left is the workspace's, right is the active file's.                                        | The status line's item (an icon and a word or a count) and its order: what the buffer is from the left, where the caret is from the right.       |
| Status bar: background progress is an item with a loading icon; only escalate to a notification when it needs attention.                                                             | Busy is the spinner in place of a glyph or mark, on the row, the tab or the tool row it belongs to; never a notice.                              |
| Quick pick: a title only when the placeholder cannot say the purpose; separators with a label to group items; icons for clear metaphors.                                             | The picker's question (above the input, only when asked something), its group headings, and its glyph column.                                    |
| Notifications: respect attention; do not send several where one will do; a modal dialog only when input is needed at once, never for a message.                                      | A notice is a float that moves nothing; a dialog (the only scrim) is for a question that must be answered; a question with a list is the picker. |
| Views: a welcome view when a view is empty, with a sentence and at most a button or two.                                                                                             | The one empty state: a glyph, a title, one sentence, at most one button.                                                                         |
| Context menus appear where the thing is; the command palette is the one constant place.                                                                                              | Context menus are the system's own; the picker is the one constant place, under the title bar.                                                   |
| Webviews: use only when the native API cannot do it; follow the theme's colour tokens.                                                                                               | Already the repo's rule for extensions (`CLAUDE.md`); a frame is given the anchors.                                                              |

## VS Code theme colour reference — read

`microsoft/vscode-docs`, `api/references/theme-color.md`.

The reference names every border the workbench _can_ draw: `tab.border`
("to separate Tabs from each other"), `editorGroupHeader.tabsBorder` ("below
the editor tabs control"), `editorGroupHeader.border`, `editorGroup.border`
("to separate multiple editor groups"), `sideBar.border` ("on the side
separating the editor"), `panel.border`, `statusBar.border`,
`titleBar.border`, `tab.activeBorder`, `tab.activeBorderTop`,
`contrastBorder` ("an extra border around elements to separate them from
others for greater contrast"), `focusBorder`, `sash.hoverBorder`,
`widget.border`, `widget.shadow`.

| Rule taken                                                                                                                                                                         | Where in DevHub                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Borders are roles, most of them optional.** A theme whose regions differ in ground leaves them unset; `contrastBorder` exists so a high-contrast theme can add them all at once. | Levels are parted by a step; `--level-edge` is DevHub's `contrastBorder`: transparent, a line under Increase Contrast. |
| `editorGroup.border` is its own role: groups are the same ground, so they need a line when nothing else does.                                                                      | The seam between panes is the one structural line.                                                                     |
| The active tab takes `tab.activeBackground` (the editor's ground) and inactive tabs `tab.inactiveBackground` (the header's).                                                       | The current tab is `--surface`; the others have no ground of their own on `--chrome`.                                  |
| `sash.hoverBorder`: the divider is quiet until the pointer is on it.                                                                                                               | The seam is the accent only under the pointer (after a delay) and while dragged.                                       |
| `focusBorder`: one colour for focus, everywhere, unless a component overrides it.                                                                                                  | `--focus-ring`, one mark.                                                                                              |
| `list.hoverBackground`, `list.activeSelectionBackground`, `list.inactiveSelectionBackground`: a list's selection is told apart by whether the list has the keyboard.               | `--wash`, `--selection-focused`, `--selection`.                                                                        |
| `widget.shadow` with `widget.border`: a widget over the editor is parted by a shadow.                                                                                              | Elevation is one token holding the ring and the shadow.                                                                |

From memory: VS Code's own default themes (Dark Modern, Light Modern) do set
`sideBar.border`, `tab.border` and `editorGroupHeader.tabsBorder`, at a
colour within a few percent of the grounds. DevHub does not follow that: a
line that is nearly invisible is still a line the eye finds, and it is the
line the owner objects to.

## Atom One Dark / One Light UI — read

`atom/atom`, `packages/one-dark-ui/styles/` (`ui-variables.less`,
`tabs.less`, `panes.less`, `tree-view.less`, `status-bar.less`,
`lists.less`), `packages/one-light-ui/styles/ui-variables.less`,
`static/variables/ui-variables.less`.

| Rule taken                                                                                                                                                                                                                                    | Where in DevHub                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Three levels of one hue**: `@level-1-color` (raised), `@level-2-color` (the base, also `@tab-background-color-active`), `@level-3-color` (the frame: `@app-background-color`, `@tool-panel-background-color`, `@tab-bar-background-color`). | `--raised`, `--surface`, `--chrome`. The tab bar and the tool panels are the same level; the active tab is the base.                                                                                                                                           |
| **The active tab opens into its pane**: `.tab-bar` draws `box-shadow: inset 0 -1px 0 @tab-border-color`, each `.tab` inherits it, and `.tab.active` has `box-shadow: none` on the base colour.                                                | The idea is kept (the current tab is the body's ground). The mechanism is not: Atom still rules a line under every other tab and between tabs, which is what DevHub copied and what reads as a cut. DevHub removes the line, so there is nothing to interrupt. |
| **Component sizes are variables, a short list**: `@component-padding: 10px`, `@component-icon-padding: 5px`, `@component-icon-size: 16px`, `@component-line-height: 25px`, `@component-border-radius: 3px`, `@tab-height: 30px`.              | The heights and the inset/gutter are tokens, a short list, from which paddings follow. Icons stay 16.                                                                                                                                                          |
| `atom-pane` has a right and bottom border of `@base-border-color`, removed on the last child.                                                                                                                                                 | The seam: a line between panes only, never on the body's outer edges.                                                                                                                                                                                          |
| The tab's close icon is scaled to nothing until hover; a modified tab shows a dot in its place.                                                                                                                                               | The tab's close and its unsaved dot.                                                                                                                                                                                                                           |
| `@text-color-subtle` is the text colour faded 40%; highlight is a lighter step.                                                                                                                                                               | Ink at strengths: `--secondary` at 66%.                                                                                                                                                                                                                        |
| Status bar: items half a component padding apart, hover and press as lighter grounds.                                                                                                                                                         | A status item's padding and its wash.                                                                                                                                                                                                                          |

Already cited by the previous language and kept: `atom/autocomplete-plus`
(`styles/autocomplete.less`) for the completion row.

## GitHub Primer primitives — read

`primer/primitives`, `src/tokens/base/size/size.json5`,
`src/tokens/functional/size/border.json5`, `functional/size/size.json5`,
`functional/shadow/shadow.json5`, `functional/border/border.json5`.

| Rule taken                                                                                                                                                                                                | Where in DevHub                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A base size scale in 4px steps (2, 4, 6, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48…), from which functional sizes are named.                                                                              | `--space-*` on 4px; every height on the list is a member of that scale (20, 24, 28, 32, 36, 44). |
| Border widths are three named values: `thin` 1px (the default), `thick` 2px, `thicker` 4px.                                                                                                               | 1px for a line, 2px for a focus mark. Nothing else; no 1.5px or 3px.                             |
| Shadows are named by what they are for (`resting` small and medium, `floating`), each a full shadow value, some with a 1px ring inside.                                                                   | Two elevations, each one token that includes its ring.                                           |
| From memory (Primer's interface guidelines, `primer/design`): focus is a 2px outline in the accent, inset (−2px) on elements that fill their container, shown for keyboard focus only (`:focus-visible`). | The focus mark.                                                                                  |
| From memory: stack and control paddings are "condensed / normal / spacious" members of the same scale rather than per-component numbers.                                                                  | One density, with compact as a single switch if it is ever wanted.                               |

## Apple Human Interface Guidelines (macOS) — from memory

Not fetchable from here.

| Rule taken                                                                                                                                                                      | Where in DevHub                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A sidebar is a distinct material beside the content, full height, joined to the toolbar above it; in a unified window there is no line between the title bar and the toolbar.   | One chrome for title bar, Sidebar and strip.                                              |
| Source-list rows: a rounded selection inset from the sidebar's edges; the selection is the accent when the list is key and grey when it is not; an icon column so labels align. | The row's shape and inset; `--selection` against `--selection-focused`.                   |
| Split views are parted by a thin divider; the divider is the drag target and takes no visual weight.                                                                            | The seam.                                                                                 |
| Control sizes are few and fixed (regular, small, mini); a window uses one size throughout.                                                                                      | `--control-height` and `--control-height-small`; which one is decided by where it stands. |
| Sheets are attached to their window and dim it; popovers and menus do not.                                                                                                      | Only a dialog has a scrim.                                                                |
| The focus ring is the accent, drawn around the control, for keyboard focus.                                                                                                     | The focus mark.                                                                           |

## Material 3 — from memory

| Rule taken                                                                                                                                                            | Where in DevHub                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A surface is told from its neighbours by **tone** first (surface container levels), by **outline** where tone cannot, and by **shadow** only when it really is above. | The one separation rule: step, then line (only between equals), then elevation (only for what floats). |
| State layers: hover, focus and press are the content colour laid over the container at fixed opacities, the same for every component.                                 | `--wash`, `--wash-strong`: the ink at 6% and 12%, once.                                                |
| A 4dp spacing grid.                                                                                                                                                   | The 4px grid.                                                                                          |

## Fluent 2 — from memory

| Rule taken                                                                                                                     | Where in DevHub                                 |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Elevation is a ramp of a few named shadows (2, 4, 8, 16, 28, 64), each a key and an ambient shadow; most UI uses two or three. | Two elevations, each a near and a far shadow.   |
| Stroke roles (a quiet divider stroke, a control stroke that must be seen, a focus stroke) rather than one border colour.       | `--line-soft`, `--line-strong`, `--focus-ring`. |

## Zed and Nova — from memory

Neither publishes guidelines; these are observations of the products.

| Observation                                                                                                                                              | Where in DevHub                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Zed: one row height for every list (project panel, outline, pickers); the title bar and the panels' headers are one ground; pickers float with no scrim. | One `--row-height`; one chrome; the picker without a scrim. |
| Zed: the agent panel's own message is a quiet box; the assistant's text is unboxed; tool calls are one-line rows that open.                              | The conversation's anatomy.                                 |
| Nova: the sidebar and the tab bar share a ground and the current tab takes the editor's; section actions sit on the section's header row.                | The frame; the Sidebar's section heading with its actions.  |
| Both: the editor's status information is small, on the editor's own ground or the frame's, never a coloured band.                                        | The status line on the pane's ground.                       |
