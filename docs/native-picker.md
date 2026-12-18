# Pickers: the quick pick

Status: built. DevHub's quick pick, and tmux's choosers in the quick
pick's look.

Every simple "which one?" in DevHub is DevHub's quick pick,
`Picker` (`shell/components/shell/Picker.tsx`, "the rule": every question
that takes a choice among options, or one line of typing, is this
control; the command line, `docs/keybindings.md`, is the one line where
commands are typed, and is the Editor's component). tmux's `choose-tree`/`choose-window`/
`choose-session`/`find-window` in control mode, and DevHub's own questions
(workspaces, themes, Agents, confirmations), use it. So do a
page's questions (`QuickPickRequestWire`, `PickerView.ask`,
`QuickPick`): rows to choose from, answered with the index, or a line
to type, answered with the text, -1 when cancelled; the Editor's file tree
asks its create, rename and delete this way. So do the Editor's own
pickers (files, buffers, live grep, symbols: `editor/page/picker/`, "One
list" below).

## One list

There is one list that is narrowed by typing and chosen from, and every
such list in DevHub is it — the window's questions, a page's quick pick
and the Editor's pickers alike. Not lists that look alike: one component
(`Picker`), one candidate pipeline (`model/picker.ts`), one scorer
(`model/fuzzy.ts`), one key table (`PICKER_KEYS`), one row.

- **The scorer** (`model/fuzzy.ts`) is fzf's: every blank-separated term a
  subsequence, smart case, bonuses at word starts, path segments and humps
  and for runs, a term in a path's basename above one that needs its
  folders. Main's workspace search, the command line's completion and the
  composers' slash commands score with it too.
- **The search text** is a candidate's names, one per line (`searchText`):
  a folder is its path and what the Sidebar calls it, an Agent its name and
  its Workspace's. Each term matches the name it matches best.
- **The English name** (`english`): a row whose label is DevHub's own
  Japanese words (a command, an action, an answer of a quick pick) says
  the same in English on its second line, before anything else the row
  says there, and is matched by either. It is written where the row is
  defined, once: a command's in `model/commands.ts`, an ex command's in its
  `defineEx`, a quick pick row's on the wire (`QuickPickRowWire.english`).
  A row whose label is data (a file, a branch, a title, an extension's
  choice) has none. The command line's menu names a command by its id; its
  details say the title and the English name under it, and what is typed
  matches the id, the title and the English name alike. A test
  (`editor/page/englishNames.test.ts`) refuses a definition without one.
- **The order** (`model/picker.ts`): the score, then a checkout before a
  worktree of it, then the shorter text, then the order given; nothing
  typed keeps the order given (a worktree after the checkouts). Pinned rows
  (what one can _do_) lead while nothing is typed and trail once something
  is; a row naming something open (`open`) leads everything and one that
  makes a branch (`creates`) trails everything. A source that ranks for
  itself (live grep) is drawn as given (`ordered`). Candidates a search
  adds are merged into the ranking; a query that extends the last one
  refines what it kept, so 100,000 files stay quick.
- **The selection** is the first row until the person moves; then it stays
  on that row while candidates come and go, and a new query puts it back
  on the first.
- **The row**: a glyph, the name with the characters the query matched
  marked, a description dimmed after it on the same line (a file's
  folder), a second line (`detail`), an accessory at its right end. Rows
  are drawn a page at a time, more as the list scrolls.
- **What may differ** is the edge only: where the candidates come from,
  what choosing does with the row and its modifiers, what a row's glyph,
  description and second line say, whether a preview column stands beside
  the list (the source's declaration, `PickerProps.preview`: there from
  the first frame or never, `design-language.md` "Whether it has a
  preview") and what fills it (the Editor's preview), and where it is mounted — a sheet over the
  window, a popover under a control (`anchor`), or a panel over the
  Editor's windows (`rect`).

## The quick pick

One look and one keyboard model, whoever asks: a header band (what is
asked, and why), a search field with the count at its end, ranked rows,
and the keys under "Keys". There is no Cancel button under
the list: it was a band spent on a mouse-only copy of Escape (the button
could not be reached from the keyboard), and a click outside the sheet
closes it as well. The footer is drawn only for a note. `PickerParts.tsx` holds the
pieces (`PickerHeader`, `PickerSearchGlyph`, `PickerRowText`); `Picker` is
drawn from them, and so is anything that draws the quick pick for state
that is not its own.

## tmux's choosers

There are none any more. tmux's `choose-tree`, `choose-window`,
`choose-session` and `find-window` were drawn with the quick pick's parts
while DevHub drew tmux's layout; since Step 3 of `docs/decisions/layout.md`
the layout is DevHub's, and choosing what a pane opens is the one picker
(`pane split --choose`, `pane tab new --choose`), answerable through the
`devhub` CLI as every prompt is.

## Keys

The quick pick is DevHub UI. Its keys are one table (`PICKER_KEYS` in
`Picker.tsx`, read as the Editor reads a key, `model/vimKeys.ts`) for every
list, wherever it came from, so muscle memory does not depend on who
asked:

| Key                               | Does                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `<Down>` `<C-n>`, `<Up>` `<C-p>`  | the next, the previous row, wrapping round                                                            |
| `<PageDown>` `<PageUp>`           | a page, stopping at either end                                                                        |
| `<CR>`                            | chooses the row                                                                                       |
| `<D-CR>` (Command-Return)         | chooses it the other way the entry names (`alternate`: the Editor's split to the right)               |
| `<D-S-CR>` (Command-Shift-Return) | chooses it the second other way (`split`: the Editor's split below)                                   |
| `<Esc>`, `<C-c>`                  | cancels                                                                                               |
| `<D-l>`                           | sends the query on, where the caller has somewhere to send it (the Editor's live grep: a result list) |

Any other key edits the field as the command line's input does
(`editor/core/cmdline.ts`): `<C-w>` deletes a word, `<C-u>` the line,
`<C-b>` `<C-e>` go to its ends, `<C-r>` puts a register (the Editor's, in
the Editor). The field is a plain one-line field and not the command line
(`lineEditor.ts`): the list's keys are `<CR>`, `<Esc>` and `<C-n>`, which on
the command line run the line, go to normal mode and complete. tmux's choosers keep tmux's keys, routed to the pty host by the
terminal, because tmux decides there.
