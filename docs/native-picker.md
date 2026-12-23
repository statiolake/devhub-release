# Pickers: the quick pick

Every simple "which one?" in DevHub is DevHub's quick pick,
`Picker` (`shell/components/shell/Picker.tsx`, "the rule": every question
that takes a choice among options, or one line of typing, is this
control; the command line, `docs/keybindings.md`, is the one line where
commands are typed, and is the Editor's component). DevHub's own questions
(workspaces, themes, Agents, confirmations, what a pane opens) use it. So do a
page's questions (`QuickPickRequestWire`, `PickerView.ask`,
`QuickPick`): rows to choose from, answered with the index, or a line
to type, answered with the text, -1 when nothing was picked; the Editor's
file tree asks its create, rename and delete this way. So do the Editor's own
pickers (files, buffers, live grep, symbols: `editor/page/picker/`, "One
list" below).

## One list

There is one list that is narrowed by typing and chosen from, and every
such list in DevHub is it — the window's questions, a page's quick pick
and the Editor's pickers alike. Not lists that look alike: one component
(`Picker`), one candidate pipeline (`model/picker.ts`), one scorer
(`model/fuzzy.ts`), one key table (`PICKER_COMMANDS`), one row.

- **The scorer** (`model/fuzzy.ts`) is fzf's: every blank-separated term a
  subsequence, smart case, bonuses at word starts, path segments and humps
  and for runs, a term in a path's basename above one that needs its
  folders. Main's workspace search, the command line's completion and the
  composers' slash commands score with it too.
- **The search text** is a candidate's names, one per line (`searchText`):
  a folder is its path and what the Sidebar calls it, an Agent its name and
  its Workspace's. Each term matches the name it matches best.
- **The English name** (`english`): a row whose label is DevHub's own
  Japanese words (a command, an action, an answer of a quick pick) is
  matched by the same in English too, which is not drawn: a second line
  is for what the first does not say. It is written where the row is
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
  makes a branch (`creates`) trails everything; a source the list only adds
  (`below`: a Workspace's files, in the new-page picker) comes after the
  rest. A row that `needsQuery` is there once something is typed;
  finds with a `within` (Go to's) are then gathered under it, the best
  find's first, and a `place` (the Workspace) whose own name begins with
  what is typed leads what is in it. A source that ranks for
  itself (live grep) is drawn as given (`ordered`). Candidates a search
  adds are merged into the ranking; a query that extends the last one
  refines what it kept, so 100,000 files stay quick.
- **Groups** (`group`): rows a source gives in groups stand under headings
  while nothing is typed. The key help (`Cmd+Q ?`) is such a source: every
  key in effect, by what one does with it, the most used first, found by
  its name, its English name or the key itself; Return runs the row, as its
  key would.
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
asked, and why), a search field with how many rows are in the list at its
end (「12 件」), ranked rows,
and the keys under "Keys". There is no Cancel button under
the list: it would be a band spent on a copy of Escape, and a click outside the
sheet closes it as well. The footer is drawn only for a note. `PickerParts.tsx` holds the
pieces (`PickerHeader`, `PickerSearchGlyph`, `PickerRowText`); `Picker` is
drawn from them, and so is anything that draws the quick pick for state
that is not its own.

## A question is words

Every question DevHub puts to the person stands in one register
(`main/questions/questions.ts`), whoever asks it. Each row carries the word
it answers with, so an asker reads a word, never a row's number, and what
became of the question is one of three things:

- the person picked a row (its word, and what they typed where it takes a
  line);
- the person closed it and picked nothing: their no;
- nobody answered it: it ran out of time, its asker is gone, it was taken
  down, or there was no window to ask in. This is never told as the
  person's no.

The window draws the questions that stand one at a time, in the order asked,
whoever asked them. A question of two rows of which one refuses
(`QuickPickRowWire.refuses`) is a confirmation, and a confirmation is not a
list: it is drawn as a dialog (`docs/design-language.md`, "Dialog") whose
answer is the other row and whose Cancel is the refusing one, with no filter
and no English line; where the answer destroys something (`destroys`: a
pane closed with work in it) Return is Cancel. A question about a secret is drawn as a card in its
Agent's conversation or as a standing notice instead (`docs/secrets.md`,
"The questions"), and waits until it is answered; what a page asks, and an
Agent's `browser ask`, in the Workspace's browser pane (`docs/browser.md`,
"The questions of a browser pane"); what an Agent needs trusted before it
starts, on the one trust sheet, which only its rows answer
(`docs/agent-gui.md`, "One question, for everything that waits"). `pane asks` lists them all; `pane answer` takes the
words of those that an Agent's act in a pane or in the browser waits on, and
says of any other where it is answered. A row that refuses
(`QuickPickRowWire.refuses`) is taken from any caller but an Agent, every other
only from the person (`docs/secrets.md`, "What only you give"). Across the wire a page's question
(`QuickPickRequestWire`) still speaks in rows' numbers; `askForPage` is the
one place they become words and back.

## Keys

The quick pick is DevHub UI. Its keys are one table (`PICKER_COMMANDS`,
`model/pagePlaces.ts`: the place `picker` of the key bindings) for every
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
the command line run the line, go to normal mode and complete.
