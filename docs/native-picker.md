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
`QuickPickSheet`): rows to choose from, answered with the index, or a line
to type, answered with the text, -1 when cancelled; the Editor's file tree
asks its create, rename and delete this way. The Editor's own pickers
(files, grep) are the Editor's (`docs/editor.md`).

## The quick pick

One look and one keyboard model, whoever asks: a header band (what is
asked, and why), a search field, ranked rows, Return chooses, Escape
cancels, the arrows and `C-n`/`C-p` move. There is no Cancel button under
the list: it was a band spent on a mouse-only copy of Escape (the button
could not be reached from the keyboard), and a click outside the sheet
closes it as well. The footer is drawn only for a note. `PickerParts.tsx` holds the
pieces (`PickerHeader`, `PickerSearchGlyph`, `PickerRowText`); `Picker` is
drawn from them, and so is anything that draws the quick pick for state
that is not its own.

## tmux's choosers

`choose-tree`, `choose-window` (`-w`), `choose-session` (`-s`) and
`find-window` stay what `docs/terminal-mode.md` says: tmux's semantics,
kept in the pty host (`ptyHost/control/chooser.ts`) — the tree, the filter,
which rows are open, what each key does, the template run on Enter. Only
the drawing changed: `ChooserSheet.tsx` draws the rows the pty host sends
with the quick pick's parts (header band, search field showing the filter,
rows with the disclosure, "current" as the accessory), in the place tmux's
box gives it. The chosen pane is still the painter's grid; the pty host
puts it `CHOOSER_HEAD_ROWS` (3) under the box's top so the header and the
field have whole rows: the header a title band one row tall, the title and
its sentence on one line in the bands' type (`PickerHeader`'s `row`, as every
floating surface's title band is), the field two. No key and no command changed.

It is mounted in the terminal page, not on the modal layer, because the
preview is a live grid the terminal's painter draws and the keys are routed
to the pty host by the terminal.

`display-menu` stays a menu: its items are chosen by their own letters and
it opens at the mouse, a pane or the status line (`-x`/`-y`) — a menu, not
a question with a filter. The quick pick would take its letters for the
filter.

## Keys

The quick pick is DevHub UI. Its keys are DevHub's one model (type to
filter, arrows, `C-n`/`C-p`, Return, Escape) for every question, wherever
it came from, so muscle memory for simple questions does not depend on
who asked. tmux's choosers keep tmux's keys, routed to the pty host by the
terminal, because tmux decides there.
