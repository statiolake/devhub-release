# The Editor: decision records

Why `docs/editor.md` is as it is. Append-only, the oldest first: a record is
never edited to match a later change; a later decision is a new record that
names the one it changes. The specification says only what is. Paths without a
prefix are under `apps/desktop/src/`.

## 1. A modern editor with Vim's keys, not a Vim (2026-12)

### What was decided

1. **Vim's keys and concepts stay**: modal editing, motions and operators,
   registers, the ex line, buffers (hidden ones included), windows, and tab
   pages, a tab being a container of splits and not a file.
2. **The look and the feedback are a modern GUI editor's**, and VS Code is the
   reference for every piece of chrome: the tab strip, the status bar, the
   command input, notifications, colours. Nothing outside the text is drawn on
   a character grid. Monospace is for buffer text, text quoted from a buffer,
   and a terminal's output.
3. **There is no message line, and no `E486` on the screen.** Each thing the
   Editor can say goes where a modern editor says it: nowhere, when a key just
   cannot do anything; the widget it happened in; a notice, for a failure or a
   state the person must know; a question, where an answer is needed.
4. **The mouse does what it does in any GUI editor**, always through one of the
   engine's own commands, so the keyboard and the mouse cannot disagree.
5. **Auto-closing brackets are off**, as in Vim. Unsaved buffers survive a
   restart, with their cursors, and with their undo history as far as it can be
   kept.

### Why

What is wanted is a modern editor that is driven as Vim is. What is worth
keeping of Vim is how text is edited; its screen is a terminal's: a grid, one
line for every message, an error code to be looked up.

### What was not chosen

A tab per file, preview tabs, dropping hidden buffers or tab pages, folding the
inputs into palettes, `unnamedplus` by default, autosave, a non-modal mode,
`Cmd+F` as a literal search. Each would change what is edited or how, which is
Vim's part.

## 2. The engine is DevHub's own, in front of Monaco (2026-12)

### What was decided

1. The Vim is a pure engine (`editor/core/`) that knows Monaco through two
   interfaces, a buffer and a view. Monaco keeps the text and draws it. It owns
   no key, no widget and no menu, and is never patched.
2. **One listener takes every key before Monaco does**, whether the engine
   knows the key or not. A key nobody handles is swallowed rather than left to
   Monaco's own bindings.
3. **Keys are named by the character they make**, never by the physical key.
4. **A macro records keys, not commands.** The keymap is DevHub's, so a key is
   the true unit: `"ap` pastes a macro as text, and `@a` of yanked text runs
   it.
5. **The search is the engine's own**, with JavaScript's regular expressions.
   Monaco draws the matches and its find widget is never made, so there is one
   last search and nothing to keep in agreement with it.
6. **The jump list and the change list are Vim's**, one per window and one per
   buffer. DevHub's Back and Forward are another thing and touch neither.

### Why

A Vim made of an editor's own keybindings and commands is limited to what that
editor's hooks let it see: a cursor on a character rather than between two, a
caret drawn as a block, an input method in normal mode each need a patch of the
editor. With every key taken in front, and the carets drawn as decorations,
none does.

## 3. After a block insert the cursors stay (2026-12)

Vim's block insert (`<C-v>…I`) leaves one cursor. Here it is an insert at N
cursors, one per line, and `<Esc>` keeps them; a second `<Esc>` leaves the
primary alone. Multiple cursors are part of the state and not a mode, so a
block insert is no special case of them, and `<Esc>` cancels one thing at a
time everywhere.

## 4. `:qa` closes the Editor's windows, never the Workspace (2026-12)

A Workspace also holds terminals and Agents, which `:qa` says nothing about. So
`:qa` closes the Editor's places in the Workspace's layout, all or none, and
the Editor itself is started again with `:restart`.

## 5. A save writes into the file; it does not replace it (2026-12)

A rename over the file would swap the old text for the new at once, but it makes
another file: its owner, ACLs and extended attributes, its other hard links and
a file mounted into a container are lost, and a file in a folder the person may
not write to cannot be saved. Vim falls back to writing in place for those same
cases, and VS Code writes in place.

So a save is in place everywhere, and what a rename would protect from is met
before the file is touched: all of the text is on the file's machine first.
What is left is a disk that fills, or a machine that loses power, during the
write itself: the file is then cut short, the save fails and says why, and the
buffer still has the whole text.

## 6. The completion menu is Monaco's suggest widget, driven by commands (2026-12)

The menu could have been one DevHub draws. Monaco's was tried first, with
everything it starts by itself turned off and only commands to open, move,
accept and close it, and nothing in it fights the engine: the page takes every
key before it does, it opens only while the text may be edited, a composition
leaves it open, and an accepted item is one undo step once it is inserted
without the command's own stops. What was left to do, writing the accepted text
where `.` finds it and making a click on a row the key, a menu of DevHub's would
have needed as well.

So it is Monaco's, in the Editor and on the command line, and it brings VS
Code's kind icons, the typed part highlighted, and the details beside it.

## 7. A place opened from outside stands in the middle; a move scrolls the least (2026-12)

A line opened from a link, a search result, a definition or a list was scrolled
to by the least it takes, so it stood on the window's last row with nothing to
read under it. Whoever opens a place wants to read there, so it is put in the
middle of the window, as after `zz`. When it is already in view with some lines
around it, nothing scrolls: the text a person is looking at does not jump.

The person's own moves in the text (`j`, `G`, `n`, `]d`, `CTRL-O`) keep the
least scroll: there the eye follows the cursor. Centring every far jump too was
not chosen; those who want it have `zz` and `editor.scroll_off`.
