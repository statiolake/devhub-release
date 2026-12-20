# Keys: one table for all of DevHub

Every key DevHub interprets — a `Cmd+Q` chord, the terminal zoom, and
every key of the Editor's Vim — is looked up
in **one table**. There is no second mechanism: the Editor's keymap, the
chords and the history keys are rows of it, and the person changes any of
them the same way (`model/keybindings.ts`).

## The rule

A **binding** is keys, in a place, to a command with arguments:

```toml
[[keybindings]]
keys = "<D-q><D-j>"       # Vim notation, a sequence
in = ["global"]           # one or more places
on = ["mac"]              # the platforms it is for; none: every one
command = "show_terminal" # a command's name
args = []                 # its arguments, if it takes any
```

- **One table.** DevHub's defaults and the person's `[[keybindings]]`
  (`settings.toml`) are the same table. The person's binding on the same
  keys in the same place **replaces** the default; `command = ""`
  **removes** it. Nothing else is special: no precedence, no `when`
  clauses, no per-surface keymap files.
- **Platforms are a value of the row.** `on` names the platforms a row
  is for (`mac`, `windows`, `linux`; one or a list, as `in`; none: every
  one). Every default DevHub ships is a row of the same shape
  (`defaultRows` in `model/keybindings.ts`: each command's `defaultKeys` in
  `model/commands.ts`, the `pane` lines' `PANE_DEFAULT_KEYS`, the page
  places' `PAGE_PLACES`), read by the reader of yours, so any of them
  may say `on` (a browser's `Cmd+R` is `on = "mac"`, its `Ctrl+R`
  `on = ["windows", "linux"]`), and on each platform the one rule above
  merges the rows for it: a row of yours on the same keys in the same
  place replaces the default there, and only on the platforms both are
  for. There is no keymap per platform and no second table. The Editor's
  grammar (its registry's entries' `keys`, `editor/core/registry.ts`) is
  keys of the same shape: a key alone is for every platform and every mode
  of its entry, `{ keys, on, in }` for the platforms `on` names (tested by
  the same `appliesOn`) and the entry's modes `in` names (the Mac's `<D-s>`
  writes in visual mode and is the last picker in normal mode), so the Editor's
  defaults in its modes differ by platform as the others do (its GUI keys
  are Command's on the Mac and Control's on Windows and Linux where Vim has
  no Control key there: `docs/editor.md` "GUI keys the editor owns"), and a
  row of yours in its modes, with or without `on`, replaces the default on
  the same keys there. Settings edits a key on the platform it runs on: when a
  command's keys differ by platform, the edit is for that platform alone
  and leaves the others' rows as they were. A platform
  DevHub does not know is refused at `keybindings[i].on`; every row is
  checked whatever platform it is for, and the conflicts on every
  platform (one on some platforms only names them), so one
  `settings.toml` reads the same on each machine it goes to.
- **Layers, outermost first.** A key passes main's layer (in front of every
  web contents, `main/shell/keyboard.ts`), which takes the `global`
  bindings and the focused region's; then, in the Editor, its engine, which
  takes its modes' (`editor/core/registry.ts`). The first layer that binds
  a key takes it.
- **A key no binding claims is the focused thing's own**: what a text
  field types, the terminal's program, a web page, an
  extension's page or frame, the Mac's editing keys on DevHub's own fields
  (`main/shell/editingCommands.ts`), and a key an input method composes.

### Keys

Vim notation (`model/vimKeys.ts`): `j`, `<C-w>`, `<D-s>`, `<M-Left>`,
`<Space>`, `<lt>`, and sequences of them (`<D-q>N`, `gd`, `<C-w>n`). A key
is **the character it types**, never the physical key: `<D-_>` is
`Cmd+Shift+-` on a US keyboard and `<D-=>` is the same key on a JIS one.
Shift is in the character (`N`, `{`), and named only for a key that has no
character (`<S-Tab>`). `D` is Command, `M` Option (or Alt), `C` Control.

### Places

| `in`                                                                              | Where the keyboard is                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `global`                                                                          | anywhere in DevHub's window, a browser tab's page included    |
| `shell` `sidebar` `agents` `conversations` `terminal` `pageHost` `editor` `modal` | that region of the window (`main/shell/keySurface.ts`)        |
| `browser`                                                                         | a browser tab's page                                          |
| `normal` `visual` `operator` `insert` `replace`                                   | the Editor, in that mode (`operator`: after `d`, `c`, `y`, …) |
| `completion`                                                                      | the Editor in insert mode while its completion menu shows     |
| `files`                                                                           | the Editor's file tree, with the keys                         |
| `picker`                                                                          | the one picker (`shell/components/shell/Picker.tsx`)          |
| `field`                                                                           | a text field DevHub draws (a composer, a dialog's field)      |

`files`, `picker` and `field` are the **page places**
(`model/pagePlaces.ts`): a page looks a key up there itself, after main's
layer has taken `global`'s and its region's (so a key bound there is said
as a conflict). Each holds its own commands, `<place>:<id>`, and only
them; such a command is bound nowhere else. One mechanism reads, checks,
sends (`EditorKeybindingsWire.places`) and looks them up (`lookupPlace`);
what differs is only which page reads which.

- `files` holds the file tree's file operations (`files:copy`,
  `files:trash`, … : `docs/editor.md` "Files: what the tree does with
  them"). The tree looks a key up there before its own list keys (`j` `k`
  `l` `<CR>` …, nvim-tree's, which are the list's).
- `picker` holds the one picker's: `picker:down` `picker:up`
  (`<Down>` `<C-n>`, `<Up>` `<C-p>`), `picker:pageDown` `picker:pageUp`,
  `picker:choose` (`<CR>`), `picker:alternate` (the other way the entry
  names: `<D-CR>` on the Mac, `<C-CR>` on Windows and Linux),
  `picker:split` (`<D-S-CR>`, `<C-S-CR>`), `picker:cancel` (`<Esc>`
  `<C-c>`), `picker:send` (the query on, where the picker has somewhere to
  send it: `<D-l>`, `<C-l>`). A click chooses the other ways with the
  same chord's modifiers held.
- `field` holds `field:submit` (`<D-CR>` on the Mac, `<C-CR>` on Windows
  and Linux): every text field DevHub draws submits by it — a
  conversation's composer and the other fields a GUI Agent sends, saves
  or answers from, a dialog's field of several lines, the Orchestrator's
  request and memory, a group's and a browser tab's comments, and an
  extension page's composer (beside the submit key the extension
  declares). Each field's hint and button title name its keys from the
  same binding.

`picker` and `field` take one key at a time: a sequence there is refused
(`invalid_key`). A key a page place leaves is the page's own: a picker's
field edits as the command line's input does, and any key that line does
not own is the field's (the platform's paste and cursor keys: Command's on
the Mac, Control's on Windows and Linux).

`completion` is looked up before `insert` while the menu shows, so a key
bound there is the menu's and keeps its `insert` binding without the menu
(`<Tab>` is `insert:acceptCompletion` there by default: the menu's item
while it shows, the ghost text or a tab otherwise). Neither may bind a prefix of the other's
keys; the same keys in both is the point. Fed keys and `.` never see the
menu.

### Commands

A command is a name, and its shape says whose it is:

- **DevHub's**: `show_terminal`, `navigate_back`, `open_command_line`,
  `show_page:<owner/repo>`, … (`model/commands.ts`; the command line
  names them).
- **An extension's**: `ext:<owner/repo>:<id>`, run by the extension
  broker, with `args`.
- **Your own**: `user:<id>`, a command of your `commands.ts` (below).
- **A page place's**: `files:<id>` (`model/fileTreeCommands.ts`),
  `picker:<id>`, `field:<id>` (`model/pagePlaces.ts`), bound in that place
  only.
- **The Editor's**: `<kind>:<id>` (`motion:wordForward`, `operator:delete`,
  `action:…`, `textObject:…`, `insert:…`, `alias:…`), its registry's
  entries, bound in its modes only.
- **`keys`**: its one argument typed as keys, without the person's own
  bindings (Vim's `noremap`). Inside it, `<Cmd>command args<CR>` runs a
  command of DevHub, an extension or yours (Neovim's `<Cmd>`), and the keys
  after it are typed once it has finished.

DevHub, extensions and you run commands the same way wherever the key was
pressed: a `user:` command bound in the Editor's normal mode and one bound
in `global` are the same call.

## The prefix

**Every key that acts on DevHub's own UI is typed after the prefix,
`<D-q>`.** Moving between panes, making, closing and arranging them, tabs,
Workspaces, the Sidebar, the pickers, the command line: each has its key
under the prefix and nowhere else, so the key is the same whatever kind of
pane has the keyboard (an Editor window, a terminal, an Agent, a browser
view, an extension's page). A kind binds no key of its own for these: the
Editor has no `<C-w>` keys, no `gt` / `gT` and no `<C-b>` by default
(`<C-w>` in normal mode is free; its Ex commands `:sp`, `:vs`, `:tabnew`,
`:q`, `:tabnext`… stay, the rule is about keys). The file tree has no
key of its own either: it is a page like any other, a row (ファイルツリー)
of the new-page picker that `<D-q>c`, `<D-q>v` and `<D-q>s` put up
(`docs/editor.md`, "The file tree"). A `<D-q>`
sequence typed in a terminal is main's: no key of it reaches the program
(`<D-q><D-q>` sends the prefix).

### Only the prefix

**A page gets every key it could want.** A pane's page — a terminal and its
program, an Agent, a conversation, the Editor, a browser tab, an
extension's page — is a whole application, and a key DevHub takes without
the prefix is a key its people lose. So a binding of DevHub's that is not
specific to the page it is pressed in (DevHub-wide: Back, the panes, the
Sidebar, the pickers) is **always after `<D-q>`**, and a key without the
prefix is either the page's own or a convention the page cannot have
anyway. Nothing DevHub-wide gets a second, unprefixed key "for
convenience"; one place's binding may not be a prefix of another's
(below).

What DevHub binds without the prefix, every one of them, and why:

| Key                                                                                                                                                                             | Where                                              | Does                                                                                                        | Why it is not after the prefix                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `<D-->` `<D-=>` `<D-_>` `<D-+>` / `<D-0>` `<D-)>`                                                                                                                               | a terminal, the Agents, the conversations          | the terminal text smaller / larger / back (`terminal_zoom_*`)                                               | that page's own text size, as a terminal app's `Cmd+-` / `Cmd+=` / `Cmd+0`       |
| the Editor's modes (`docs/editor.md`)                                                                                                                                           | the Editor                                         | its Vim, its pickers (`<D-e>` `<D-t>` `<D-f>` `<D-s>`; off the Mac `<C-S-e>` `<C-S-t>` `<C-S-f>` `<C-S-s>`) | the Editor page's own keys                                                       |
| `Cmd+[` `Cmd+]`, `Cmd+L`, `Cmd+R`, `Cmd+T`, `Cmd+W`, `Cmd+Shift+N`, `Cmd+Shift+O`, `Cmd+Shift+C`, zoom; on Windows and Linux `Ctrl` with the key and `Alt+←` `Alt+→` (the page) | a browser tab and its pane's chrome                | the tab's own Back, address, reload, tabs, … (`browser_*`, `docs/browser.md`)                               | the browser page's own keys, as a browser's on that platform                     |
| `Cmd+C` `Cmd+X` `Cmd+V` `Cmd+A` `Cmd+Z`                                                                                                                                         | a field of DevHub's own chrome                     | edit (`main/shell/editingCommands.ts`)                                                                      | the field's own, the Mac's editing keys                                          |
| `Cmd+F`, `F3`, `Cmd+Shift+M`, `Cmd+Return`, `Esc` / `Ctrl+C`                                                                                                                    | a conversation                                     | find in it, dictate, send, stop the Agent                                                                   | the conversation page's own                                                      |
| `Esc`, arrows, `Return`, `Tab`                                                                                                                                                  | a picker, a dialog, a menu, the Sidebar, a popover | close, move, choose                                                                                         | only while that thing has the keyboard: its own keys, never a page's             |
| `<D-q>`                                                                                                                                                                         | everywhere                                         | the prefix                                                                                                  | `Cmd+Q` is the Mac's Quit: no page can have it anyway (`<D-q><D-q>` sends it on) |

The mouse's side buttons and the trackpad's swipe walk Back and Forward
(`main/shell/historyKeys.ts`); they are not keys and take none from a page.
The table's own defaults are held to this by `commands.test.ts` ("takes no
key without the prefix but a page's own"), which names each one with its
reason: a new unprefixed default fails until it is written there, and only
a page's region (`editor`, `terminal`, `agents`, `conversations`,
`pageHost`, `browser`) or a page place (`files`, `picker`, `field`) may
carry one.

The defaults are rows of the one table (`PANE_DEFAULT_KEYS` in
`model/paneCommands.ts` and `defaultKeys` in `model/commands.ts`, in
`global`), each a command the `:` line and `devhub` run too. After `<D-q>`:

| Key                                | Does                                                                                                                                                                                                        | Command                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `h` `j` `k` `l`                    | go to the pane that way                                                                                                                                                                                     | `pane go <direction>`                                                                |
| `H` `J` `K` `L`                    | move the focused pane to that edge of its tab                                                                                                                                                               | `pane move focused <direction>`                                                      |
| `v` / `s`                          | choose what opens to the right / below (the picker)                                                                                                                                                         | `pane split right --choose`, `pane split down --choose`                              |
| `V` / `S`                          | "the same" to the right / below                                                                                                                                                                             | `pane split right --same`, `pane split down --same`                                  |
| `c` / `C`                          | a new tab, choosing / with "the same"                                                                                                                                                                       | `pane tab new --choose` / `--same`                                                   |
| `n` `p`, `<D-n>` `<D-p>`           | the next / previous tab (on the Sidebar: row)                                                                                                                                                               | `next_tab`, `previous_tab`                                                           |
| `N` / `P`                          | move the tab right / left                                                                                                                                                                                   | `pane tab move next`, `pane tab move prev`                                           |
| `x` / `X`                          | close the pane / its tab (asking, when its kind would lose)                                                                                                                                                 | `close_selection` / `pane close --scope tab`                                         |
| `z` / `T`                          | zoom the pane / move it to a tab of its own                                                                                                                                                                 | `pane zoom` / `pane move focused new-tab`                                            |
| `o`                                | the next pane of the tab, round                                                                                                                                                                             | `pane focus next`                                                                    |
| `w`                                | choose a tab or pane to go to (the picker)                                                                                                                                                                  | `pane focus --choose`                                                                |
| `m`                                | move the pane to a tab chosen in the picker                                                                                                                                                                 | `pane move focused --choose`                                                         |
| `<D-s>`                            | resume: the last picker closed, of any source (Go to, a list of the palette, the Editor's files and grep), with the query and the row it was closed on; a question is not resumed (closed, it was answered) | `resume_picker`                                                                      |
| (no key)                           | move the pane to an edge of tab N; put all of tab N into the tab on screen                                                                                                                                  | `pane move focused <direction> --tab N`; `pane tab join N <direction> [--of <pane>]` |
| `b`                                | fold the Sidebar to its rail, or open it again                                                                                                                                                              | `toggle_sidebar`                                                                     |
| `d`                                | what was opened over the pane goes to a pane of its own, right                                                                                                                                              | `detach_page`                                                                        |
| `D`                                | put the newest alert away                                                                                                                                                                                   | `dismiss_alert`                                                                      |
| `[`                                | read back through the focused terminal and copy from it (below)                                                                                                                                             | `terminal_scroll_mode`                                                               |
| `=`                                | make the tab's panes equal                                                                                                                                                                                  | `pane equalize`                                                                      |
| `F`                                | fix the pane's size, or free it: fixed, it keeps its width (its height, stacked) when other panes come, go or are resized, until it is resized itself                                                       | `pane fix toggle`                                                                    |
| `<Left>` `<Right>` `<Up>` `<Down>` | narrower, wider / taller, shorter, by five cells                                                                                                                                                            | `pane resize focused --width`, `--height`                                            |
| `<D-x>`                            | swap the pane with the next in its split                                                                                                                                                                    | `pane swap focused`                                                                  |
| `<D-o>` / `<M-o>`                  | rotate its split on / back                                                                                                                                                                                  | `pane rotate` (`--reverse`)                                                          |
| `,` / `.`                          | Back / Forward                                                                                                                                                                                              | `navigate_back`, `navigate_forward`                                                  |
| `r`                                | rename what has the keyboard (a tab; an Agent on the Sidebar)                                                                                                                                               | `rename_selection`                                                                   |
| `:` / `?`                          | the command line / this table, on screen                                                                                                                                                                    | `open_command_line`, `show_chord_help`                                               |
| `0`–`9`                            | the Workspace of that number                                                                                                                                                                                | `select_entry_<n>`                                                                   |

**Broadcast** (tmux's synchronize-panes) has no default key, on purpose:
typing into several shells at once is asked for by name. It is
`toggle_broadcast` on the command line ("タブの全ターミナルへの同時入力（ブロードキャスト）を切り替える",
"Toggle Broadcast: Type into Every Terminal of the Tab"), `pane broadcast
on|off|toggle [--tab N]` from a binding or `devhub --tell`, and a key a
person binds themselves (`command = "toggle_broadcast"`). While a tab
broadcasts, what the person types in one of its terminals (keys, a paste,
an IME's text) is written to every terminal that is the top page of a pane
of that tab; the rule is in `docs/terminal-mode.md` ("Broadcast").

**Three ways to open, one mechanism** (`pane split`, `pane tab new`):

- **a terminal** in the focused pane's folder and host (the CLI's default:
  `pane split down`);
- **choose** (`--choose`): the one picker, a row per thing that can be
  made, each made at once when chosen (a terminal; an Agent of each
  profile the menu shows, started with the defaults; an Editor window on
  a new buffer or on a buffer a window shows; a browser tab), then what
  can be gone on with (each earlier session of an Agent's CLI that ran in
  the Workspace's folder, newest first, resumed in a new Agent; its last
  exchanges are previewed beside the list, and a listing that cannot be
  read is a row that says why), then the
  Workspace's things a pane may show again. No row asks a second
  question. The CLI answers with the row's word (`devhub pane asks`,
  `devhub pane answer <question> new:terminal`, `new:agent:<profile>`,
  `new:agent:resume:<profile>:<session>`,
  `new:editor:buffer-<n>`, `browser:<id>`); `--kind agent --profile <id>`
  is the same Agent without the picker;
- **the same** (`--same`; `:split`, `:vsplit`, `:tabnew` anywhere): another
  like the focused pane, as its kind defines it (one function of the kind,
  `PageKindPort.same`): an Editor window, a new window on the same buffer
  (`:vs file`: that file; `:tabnew`: an empty buffer); a terminal, a new
  terminal in the same folder and host; an Agent, a new Agent of the same
  profile; a browser view, a new one at the same address; a shared page
  (an extension's page, the group chat, the board), the same page shown in
  the new pane, the old one dimmed.

`:split`, `:vsplit`, `:tabnew`, `:close`, `:q`, `:tabclose`,
`:tabnext`, `:tabprevious` and `:terminal` (a new terminal
below the focused pane, with the keys) are commands of
every pane: typed in an Editor they are the Editor's (its counts, its
file argument), anywhere else DevHub runs them on the focused pane. An
Editor-only command (`:w`) typed elsewhere stays refused, with why.

**Reading back in a terminal** (`<D-q>[`, `terminal_scroll_mode`): the
keys are DevHub's until the mode is left, none reaches the program. A
cursor moves over what the terminal shows with Vim's keys (`h` `j` `k` `l`,
`w` `b` `e`, `0` `^` `$`, `H` `M` `L`), and the history moves when it passes
the top or bottom, by half pages and pages (`<C-u>` `<C-d>`, `<C-b>`
`<C-f>`), and to either end (`g`, `G`). `v` begins a selection by
characters, `V` by lines; `y` (or `<CR>`) copies it and leaves; `<Esc>`
puts a selection away, then leaves; `q` leaves. Leaving shows the end of
the history again. A selection stays on its text however far the view
scrolls, and `y` copies all of it, the rows that left the screen included.

**Keys act on what has the keyboard.** `x` and `r` close and rename the
focused thing: with the keyboard in a pane, the pane and its tab; on the
Sidebar, the selected row. `n` / `p` go to the next or previous tab, or
row on the Sidebar.

### Keys that moved

No old key is kept beside its new one.

| Was (after `<D-q>`)           | Now (after `<D-q>`)                                         | What                                              |
| ----------------------------- | ----------------------------------------------------------- | ------------------------------------------------- |
| `wh` `wj` `wk` `wl`           | `h` `j` `k` `l`                                             | go to the pane that way                           |
| `wH` `wJ` `wK` `wL`           | `H` `J` `K` `L`                                             | move the pane to that edge                        |
| `sh` `sj` `sk` `sl`           | none: `:pane split <direction>`, the first row of `v` / `s` | split with a terminal                             |
| `st`                          | none: `C` in a terminal, the first row of `c`               | a new tab with a terminal                         |
| `Sl` / `Sj`                   | `v` / `s`                                                   | choose what opens right / below                   |
| `Sh` / `Sk`                   | none: `:pane split left --choose`                           | choose what opens left / above                    |
| `St`                          | `c`                                                         | a new tab, choosing                               |
| `wt`                          | `T`                                                         | the pane to a tab of its own                      |
| `wz`                          | `z`                                                         | zoom                                              |
| `w=`                          | `=`                                                         | equalize                                          |
| `w<lt>` `w>` `w+` `w-`        | `<Left>` `<Right>` `<Up>` `<Down>`                          | resize                                            |
| `wx`                          | `<D-x>`                                                     | swap                                              |
| `wr` / `wR`                   | `<D-o>` / `<M-o>`                                           | rotate                                            |
| `w1`–`w9`                     | none: `w`, the chooser                                      | the tab of that number                            |
| `h` / `l`                     | `,` / `.`                                                   | Back / Forward                                    |
| `N` / `P`                     | move the tab right / left                                   | `pane tab move next`, `pane tab move prev`        |
| `]` / `[`                     | `<D-]>` / `<D-[>` alone                                     | next / previous Agent (they had both)             |
| `,`                           | `r`                                                         | rename                                            |
| `v` `s` `c` (the same)        | `V` `S` `C`                                                 | "the same" right / below / in a new tab           |
| `V` `S` `C` (choosing)        | `v` `s` `c`                                                 | choose what opens right / below / in a new tab    |
| `r`                           | `<D-r>`                                                     | refresh branches, pull requests and issues        |
| `<C-b>` (Editor, normal mode) | none: the new-page picker's ファイルツリー (`v` `s` `c`)    | the file tree                                     |
| `c`                           | `A`                                                         | a new Agent in this Workspace                     |
| `J`                           | `<D-S-j>`                                                   | Scratch and back                                  |
| `T`                           | `<D-S-t>`                                                   | reopen what was closed                            |
| `m`                           | `<D-m>`                                                     | the notification history                          |
| `o`                           | none: `h` / `l`                                             | between the Orchestrator's conversation and board |

Without the prefix, gone (the page has them back):

| Was (no prefix)                                                                                 | Now                 | What           |
| ----------------------------------------------------------------------------------------------- | ------------------- | -------------- |
| `<D-[>` / `<D-]>` (the window's ground, the Sidebar, the Agents, the conversations, a terminal) | `<D-q>,` / `<D-q>.` | Back / Forward |
| `<M-Left>` / `<M-Right>` off the Mac (the same, but a terminal)                                 | `<D-q>,` / `<D-q>.` | Back / Forward |

In the Editor's normal mode, gone with no key in their place (the prefix
keys above do the same for every pane; each is still an entry a
`[[keybindings]]` row can name, `action:splitVertically` …): every key
that begins with `<C-w>` (Vim's window keys, `<C-w>]` and `<C-w>d`
among them, and their control forms), `gt`, `gT`, and `<C-b>` (the file
tree: a row of the new-page picker). The Editor's `:sp` and `:vs`
open below and to the right, as `s` and `v` do. The diagnostics at the cursor,
which `<C-w>d` showed, are `:diagnostic` (the Editor's menu runs it).

### The Editor's own keys

DevHub is its own editor, so these are its defaults and nobody's
configuration. Where one sits on a key Vim gives another command, that
command has no default key (it is still an entry a `[[keybindings]]` row
can name).

| Key (mode)                                                    | Does                                          | Command                                              | Vim's on that key, now unbound                  |
| ------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| `<D-e>` / `<D-t>` (normal; `<C-S-e>` / `<C-S-t>` off the Mac) | the files / the buffers, in the picker        | `action:pickFiles` / `action:pickBuffers`            |                                                 |
| `<D-f>` (normal; `<C-S-f>` off the Mac)                       | live grep, in the picker                      | `action:pickGrep`                                    | `/` (still `<D-f>` in visual, insert)           |
| `<D-s>` (normal; `<C-S-s>` off the Mac)                       | the last picker again, as it was closed       | `action:pickResume`                                  | `:w` (still `<D-s>` in visual, insert)          |
| `gh`, `K` (normal)                                            | hover                                         | `action:hover`                                       |                                                 |
| `go`, `<C-]>` (normal)                                        | go to the definition                          | `action:definitionJump`                              |                                                 |
| `gy` (normal)                                                 | go to the type's definition                   | `action:typeDefinition`                              |                                                 |
| `gI` (normal)                                                 | go to the implementation                      | `action:implementation`                              | `action:insertColumnOne`                        |
| `gr` (normal)                                                 | the references, in a result list              | `action:references`                                  |                                                 |
| `gR` (normal)                                                 | rename                                        | `action:rename`                                      |                                                 |
| `g.` (normal, visual)                                         | code actions                                  | `action:codeAction`                                  |                                                 |
| `gd`, `g;` (normal)                                           | the diagnostics at the cursor, in a float     | `action:diagnosticFloat`                             | `motion:localDeclaration`, `motion:changeOlder` |
| `gp` (normal)                                                 | the Workspace's diagnostics, in a result list | `action:diagnosticsList` (what `:diagnostics` runs)  | `action:putCursorEnd`                           |
| `<M-n>` `<C-n>`, `]d` / `<M-p>` `<C-p>`, `[d`                 | the next / previous diagnostic                | `motion:nextDiagnostic`, `motion:previousDiagnostic` | `motion:down`, `motion:up` (`j`, `k`)           |
| `gq`, `gw` (normal, visual)                                   | format, the cursor staying where it was       | `operator:formatKeep`                                | `operator:format`                               |
| `<M-i>`, `<C-s>` (insert, on the Mac)                         | signature help                                | `insert:signatureHelp`                               |                                                 |
| `<Tab>` (completion)                                          | accept the selected item, or the first        | `insert:acceptCompletion`                            |                                                 |

`grr` `grn` `gra` `gri` `grt` are no keys: `gr` is a command, not a
prefix. After the prefix, `<D-b>` shows the Workspace's browser
(`show_browser`).

Unchanged: `<D-n>` / `<D-p>` (next / previous tab; `n` `p` too), `g` (go to a Workspace or Agent), `<D-j>`, `O`, `<D-e>`, `e`,
`f`, `i`, `a`, `u`, `R`, `W`, `M`, `d`, `<lt>`, `+`, `y`, `Y`, `{`, `}`,
`<D-t>`, `<M-Up>`, `<M-Down>`, `<D-q>`.

Not defaults, because they are one person's habits and need logic: a
helper pane toggled at 40 %, copying the last command's output,
synchronised input. They are written as `user:` commands (below).

## Anomalies are said

- **Conflicts.** In any one place, counting `global` with it, no key
  sequence may equal another or be a prefix of one (it could never be
  typed). A table that breaks this, names an unknown place or command, or
  a key that is not one, is refused when the file is read, with the entry
  named (`checkKeybindings`); DevHub keeps the last table that read.
- **The Editor's modes** are checked by the Editor, which knows its
  entries: a binding it refuses (an entry it has not, a key its grammar
  owns such as a count or `"`, a plain character first in insert mode, a
  prefix of another) is left out and said in one notice, as is a binding
  whose first key main's layer takes first.
- **A command that fails** — unknown to the broker, or one that throws —
  is said as an error where it was run (under the command line it was
  typed in, or a notice).

## Your own commands

`commands.ts` in DevHub's config directory (beside `settings.toml`) holds
your commands, in TypeScript:

```ts
import type { ExtensionContext } from "@devhub/api";

export function activate(ctx: ExtensionContext): void {
  ctx.commands.register(
    "copyPathWithLine",
    async () => {
      const at = await ctx.ui.active();
      if (at === undefined) throw new Error("no file in the Editor");
      const line = at.selections[0]?.startLineNumber ?? 1;
      await ctx.clipboard.write(`${at.file}:${String(line)}`);
    },
    { title: "ファイルのパスと行番号をコピー" },
  );
}
```

and a binding names one as `user:copyPathWithLine`.

A command lays out the panes with `ctx.layout.pane(words)`: one `pane`
command as its words, answering what it said and its data (`pane list`'s
`panes`). A helper terminal at the right, 40 % wide, shown and hidden by one
key:

```ts
ctx.commands.register("toggleHelper", async () => {
  const listed = await ctx.layout.pane(["list"]);
  const panes = (
    listed.data as {
      panes: {
        id: string;
        onScreen: boolean;
        focused: boolean;
        zoomed: boolean;
      }[];
    }
  ).panes.filter((one) => one.onScreen);
  const focused = panes.find((one) => one.focused);
  if (focused === undefined) return;
  if (panes.length === 1) {
    await ctx.layout.pane(["split", "right", "--size", "40%", "--focus"]);
  } else if (focused.zoomed) {
    // Hidden: give the tab back to both, the keys to the helper.
    await ctx.layout.pane(["zoom", focused.id]);
    await ctx.layout.pane(["focus", panes[panes.length - 1]!.id]);
  } else {
    // Shown: the first pane fills the tab again.
    await ctx.layout.pane(["focus", panes[0]!.id]);
    await ctx.layout.pane(["zoom", panes[0]!.id]);
  }
});
```

There is no `:only`, and no key or command that closes a tab's other
panes: another pane may hold something that is waiting (the editor a
`git commit` waits on). Zoom (`<D-q>z`) gives one pane the whole tab and
closes nothing.

A command's `title`
(`CommandOptions`, optional) is what it does, in one line: the command
line's completion shows it beside the menu and `--help` says it, as a
built-in command's title; with none, they say its usage alone. It runs as an
extension's `ui` part does: its types stripped, in the sandboxed UI runner,
with the extension API alone and a fixed set of its capabilities (read and
edit the Workspace's buffers, ask and tell, write the clipboard, open a
URL, the Workspace's terminal, its panes with `ctx.layout.pane([...])`, read
settings): never this Mac's files,
programs or network. A change to the file is taken at once; a file that
does not load, and a command that throws, is said.

## The command line

Every command is also run by name, with one grammar
(`model/commandLine.ts`), the same one a binding's `args` are read by:

````

:[range]name [flags and arguments]

```

- A command has **one declaration**: its name, title, what it needs (an
  Editor, a Workspace, nothing), whether it takes a range, and **a set of
  signatures** (overloads), each plain data: its positionals and flags,
  each with a schema (below). A set may be derived from a registry by the
  registry's owner, published again whenever the registry changes: `set`
  has one signature per setting (`key` the literal setting key, `value`
  that setting's schema), DevHub's and each enabled extension's alike
  (an extension's declared in its manifest, keyed `<name>.<setting>`,
  `docs/editor-extensions.md` "Settings"); `setlanguage`, `setbuffer`
  and `setwindow` have one per setting that admits that scope. No list
  is written twice. Reading,
  refusing, completing and `--help` all come from the declaration.
- **Lexing knows no types and no commands.** A token is, by its shape
  alone: a word (`true`, `4`, `dos`, `editor.tab_width`: an untyped
  scalar); a quoted string (`'…'` literal, `"…"` with `\"` and `\\`,
  `\x` escaping one character in a word: always a string); a JSON value
  (a token that starts with `{` or `[`, read to where it balances, with
  JSON's strings inside; a string that must start with one is quoted); or
  a flag, read as the `devhub` CLI reads its words (`main/cli/words.ts`):
  `-s`, `--name`, `--name=value`, `--` ends the flags, `--help` or `-h`
  asks for help.
- **Resolution: exactly one signature must accept the tokens.** A word is
  coerced to the schema it meets (`4` is a number for a number and a
  string for a string, `dos` the enumeration it spells), a quoted string
  is only ever a string, and a JSON value only a list or an object. A flag
  that takes a value takes `--name=value` or the next token. Any argument
  or flag may tell the signatures apart; the first has no special
  standing. If none accepts, the error is the nearest signature's: the
  argument, what it expected, and where (`value: "mac" は "unix"、"dos" のいずれかではありません`). If more than one accepts, the line is refused as ambiguous,
  naming them: no signature has precedence, as no binding has.
- **A command that interprets its own line** is a kind of command, decided
  by its name before the rest is lexed: the Editor's ex commands
  (`:s/a/b/g`, `:g/x/d`, `:normal`, `:w!`) get the line after their name as
  typed. Only such a command declared `range` takes a range (`%`, `5,10`,
  `'<,'>`, read by Vim's addresses), and a name may be abbreviated down to
  its declared abbreviation (`:s`, `:w`).
- **The Editor's actions and aliases** are commands of the line too, by
  the names bindings give them: `action:<id>` and `alias:<id>`, titled by
  their entries, run in the focused Editor as their keys would be in the
  mode the line was opened in (`docs/editor.md` "Actions on the command
  line"). An Editor's command (an ex command, an action) is a disabled
  item where there is no Editor, and an action of another mode than the
  line's is disabled in it, saying why. The file tree's commands
  (`files:<id>`) are too, run on the tree's cursor row from a line opened
  in its window, and disabled on any other line.
- **Every command is on the line**, an entry of its completion whether or
  not it would do something now: one that would not is a disabled item.
  The only ones left out cannot run from a line at all, and are listed in
  one place with why (`NOT_ON_THE_LINE`, `model/commandLineEntries.ts`):
  `forward_prefix` (a key to pass on, and a line has none) and the line
  itself (`open_command_line`, the Editor's `:`).
- **A button or a menu item runs a command**, the one its key and the
  line run (`runCommandLine` from a page, `runCommand` from a menu):
  the title bar's buttons, the browser pane's toolbar, the menu bar's
  items, a pane's tab strip. What a person can press that is not a
  command is one list with why (`model/actsOutsideCommands.ts`): an act
  on the one row or card pressed (the selection's is the command), a
  change to how the element pressed is drawn, an answer to what is in
  front of it, a piece of content opened or copied where it is drawn,
  an edit of the Settings form and its sections' own acts on what they
  show, an extension page's own controls, and the phone's own page (its
  sign-in, its router). Settings runs its buttons' commands as the
  window's pages do (Theme: Preview… is `preview_color_theme`); a page's
  overlay's 引き継ぐ takes over the page it is over, as the pane's toolbar
  does (`browser_take_over` toggles the selected Workspace's).
  The pages the phone shares run their commands there too, through
  the phone's call, which runs only the commands whose act the phone
  already has and refuses any other line saying so
  (`model/phoneCommands.ts`). A test
  counts every press of the pages and the menus against it, so a new
  button that bypasses the commands fails until it runs one or is
  written down there; what should be a command and is not yet is marked
  so in it.
- **A binding's `args`** are each one token of the same shapes (a flag; a
  JSON value when it starts with `{` or `[`; else a word, blanks and all),
  resolved as a line is.
- **Help** lists the signatures. **Completion** at the caret is the union
  of what the signatures still consistent with the tokens before it
  expect there: after `:set editor.incremental_command ` it offers `""`, `nosplit` and `split`;
  inside an object literal, the keys its schema declares.

### Where it is typed

**There is one command line.** `:` (in the Editor's normal or visual
mode), `/` and `?` (in the Editor or a code view: an extension page's
`codeView` or `diffView`), and `<D-q>:` (anywhere) are keys that open it;
the key is the only thing that differs, and nothing after it knows which
key it was. The rest follows from two facts, each in one place:

- **Where it is** (`editor/page/lineLayer.ts`): one layer of the window's
  document, at the top of the window where its sheets drop, over every
  region and the Sidebar, with nothing dimmed — what a line previews
  (`:s`'s matches, a search's) stays in sight. Every line is drawn there,
  in one component (`editor/page/CommandLine.tsx`) with one markup and
  one style: the font is the Editor's, worn by the document
  (`editor/monaco/theme.ts`, put on by `ShellDocument` alone; the Editor
  reads it), the menu is the one completion menu. A search line
  (`editor/page/lineSearch.ts`) shows what it finds as it is typed, its
  count at the field's end; why a line failed, and a command's usage
  where there is no buffer, are under the field. A command's output of
  more than one line is the Editor's output buffer, not the line's.
- **The `:` line is the history's picker.** Under the field are the lines
  run before, newest first, narrowed by what is typed as a picker narrows
  (`historyRows`); beside them, once a line names a command, what it would
  run: the command's name, title, usage and keys. The history is main's
  (`main/shell/commandLineHistoryFile.ts`: one file in the user data, read
  at start, written on every line run), so it outlives the app. A search
  line has no list.

  | Key                       | Completion menu open       | Menu closed                         |
  | ------------------------- | -------------------------- | ----------------------------------- |
  | `<Down>` / `<C-n>`        | next candidate             | next history row                    |
  | `<Up>` / `<C-p>`          | previous candidate         | previous history row                |
  | `<Tab>`                   | take the chosen candidate, or the first; the menu closes | put the chosen row in the field; with none chosen, open the menu |
  | `<CR>`                    | take the chosen candidate  | run the chosen row, else what is typed |
  | `<C-e>`                   | close the menu, typed text back | —                              |
  | any other key             | typed                      | typed; no row is chosen any more    |

  The menu comes first: while it is open the keys are its own, and a
  candidate taken runs nothing.
- **It is there at once**, the first time as every time: it is drawn and
  given the keys in the task of the key that opened it (`openCommandLine`
  draws it with `flushSync`, `CommandLine` makes it in a layout effect),
  so a key typed straight after `:` or `<D-q>:` is the line's. Nothing
  asynchronous comes first: not the Editor's theme (a line opened before
  it is worn takes its keys and shows them when it is, and an Editor drawn
  after it takes none of them), not main (the
  history is mirrored ahead, and DevHub's commands fill the menu in when
  main answers). The document makes one line out of sight before it can
  open one (`prepareLine`, in `DocumentCommandLine`, before any Editor is
  drawn), so no line pays Monaco's first editor and the line's first run.
- **What it runs in is what has the keys** (`LineTarget`), decided when it
  opens: the Editor or code view the focus is in (or, the focus nowhere,
  the region the keyboard is placed on), else none. `<D-q>:` with the keys
  in an Editor opens the line there as `:` opens it — `{count}:`'s range,
  a visual selection's `'<,'>`; from insert mode as `<C-o>:` — so in the
  Editor the two are one key: the same line, the same place, the same
  completion, the same effect (`<D-q>:w` writes the buffer). With no
  Editor, the Editor's commands are named and refused with why. Its
  registers and settings are the Editor's it runs in; with none, the
  document's (the person's settings, `shell/window/documentLine.ts`).
  Run, `<C-c>` or `<Esc>` in its normal mode close it and give the keys
  back to what had them. The keys going elsewhere (a click outside it,
  another region, a sheet) close it without running, the keys staying
  where they went; a click in the Editor it runs in keeps it, and the
  next key is the line's.
- **It owns the keys** until it is run or closed (`keepLine` and `toLine`
  in `editor/page/controller.ts`). Nothing that happens to the Editor
  under it closes it: an open's position set, the file read again, an
  edit from outside, another file opened in its window. It is opened
  again in the current window's engine as its key opened it, with its
  text and focus kept. The keys given to the Editor while it is open (a
  file opened from outside places them there) are given to it; a key
  that comes to a window goes into it, and so does one typed before it
  was drawn (held while the window's file was read, say). No key typed
  for the line reaches the buffer. If no window can take it (a question
  or a running command holds the keys), it is closed and a notice says
  why. What was typed in it is not lost: it is the newest line of its
  history, and the notice says that `<Up>` in the next line brings it
  back.

- **One history** (`editor/page/commandHistory.ts`): main keeps the `:`
  lines typed, for the window, whichever key opened the line and whatever
  it ran in, so a line typed after `:` comes back after `<D-q>:` and on
  the Sidebar. As in Vim (`:help cmdline-history`), it holds the lines
  typed, not the ones fed (a mapping, `:normal`). A `/` `?` line is a
  pattern, another kind of line: its history is the Editor's search
  history (`core/search.ts`).
- **It is one line of the Editor's own component** (`lineEditor.ts`):
  Monaco and the Vim engine with the person's bindings, opened in insert
  mode. The lines of its kind typed before are the lines above it, as in
  Vim's command-line window, so `<Up>` and `k` reach them, `<Esc>` is
  normal mode and `<Esc>` there leaves, `<C-r>` puts a register.
- **One table** names every command, wherever the line is: DevHub's
  (`new_workspace`; a page's `show_page:<owner/repo>`,
  which opens it as a pane; an extension's `ext:<owner/repo>:<id>` and its
  `extension_info:` and `extension_log:`, and for an extension the settings
  name that does not run (not installed at its version, not allowed,
  damaged) its `extension_info:` reading why, which says so with the way to
  Settings ▸ Extensions; yours, `user:<id>`; a task entry
  on the task in view, `task:<owner/repo>:<id>`; each with the keys in
  effect in its title, `model/commandLineEntries.ts`), and the Editor's (its
  ex commands and the enabled extensions' `:Name`, declared
  `needs: "editor"`). An extension's or your command takes the words after
  its name, as a binding's `args`. One set of ports reaches main for every
  line (`CommandLineBridge`).
- **A command that would do nothing here now is a disabled item**, never
  left out and never a row of its own kind: one of DevHub's whose key
  would be a no-op (the chord resolver has nothing for it to act on: no
  Agent to rename, no history to go back through), and the Editor's where
  there is no Editor. Its item is the one completion menu's disabled state
  (`CompletionItem.disabled`: `--tertiary` ink, no hover; `<C-n>` and the
  cursor keys pass over it, it is never the selection `<CR>` or `<Tab>`
  takes, and a press on it does nothing). Typed out and run, it is refused
  where it runs, saying why: `{name}: 今は何もできません` for DevHub's, the
  Editor's refusal below for the Editor's.
- **Who runs a line is its head's** (`whoRuns`). In an Editor every line
  it is given is the Editor's to read, however it came — typed, `@:`, a
  mapping, `:normal` — and one naming DevHub's command it hands to main
  (`DevHubLines`, read in `runEx`), which runs it through `runCommand`,
  the path its key takes; so `@:` runs a DevHub line again as DevHub's.
  With no Editor, DevHub's command goes to main and any other is refused
  under the line, saying why (`write はエディタのコマンドです: ここにエディタはありません`);
  never silently dropped. A `/` `?` line is a pattern, always the
  Editor's. What a line DevHub ran says back (`LineAnswer`): refused, or a
  command with nothing to act on now, the line opens again with what was
  typed and why under it; a command's usage (`--help`) is the output
  buffer `:{name} --help` in an Editor, as the Editor's own commands' is
  (`docs/editor.md` "Command output"), and under the line where there is
  no Editor, which has no buffers.
- **Its own keys** are few, as a list's Return is a widget's: `<CR>` runs
  the cursor's line as it reads (with an item of the menu selected it
  takes that item first, and the next `<CR>` runs), `<C-c>` and
  `<Esc>` in normal mode close it, and `<Tab>` completes in insert mode:
  it opens the menu with its first item selected, and while the menu shows
  it takes the selected item (the first when none is selected) and closes
  the menu, as `<Tab>` does in a buffer (`insert:acceptCompletion`). It
  never goes through the items. A paste is one line, however it comes:
  the clipboard's event and every key bound to the paste act (`<Paste>`;
  the Mac's `<D-v>`, insert mode's `<C-v>` on Windows and Linux, a key of
  yours bound to `insert:guiPasteInsert` or `alias:guiPaste`) reach the
  line's own paste entries (`page/linePaste.ts`), which put the event's
  text, or the clipboard, as one line, in normal mode before the cursor
  as `P` would. The line the document opens with no Editor (`<D-q>:`)
  keeps the clipboard as an Editor does: read again as it opens, when the
  window gets the focus, after each write.
- **Completion is the Editor's**: its one completion menu (Monaco's suggest
  widget, `page/completion.ts`, drawn by the same rules as in a buffer)
  over the line's language features (`lineFeatures.ts`), which answer from
  the one table (`lineCompletion.ts`, `complete`): a command's name, or what
  its signatures expect at the caret. A command's row is laid out as an
  Editor completion's: its kind's icon, its name as inserted
  (`show_page:statiolake/review-relay`), then its title (「レビュー」)
  small and dim at the right; its usage and help (what it does, where it
  belongs, the keys that reach it) are the details beside the menu. It is
  matched on its name, its title, its English title and where it belongs.
  Past the name of a command that reads
  its own line, that command's own completion answers (the Editor's:
  `cmdlineComplete.ts`, files, buffers, settings, an extension's words;
  with no Editor, nothing).
- **Typing never selects.** `<C-x><C-o>` opens the menu with
  nothing selected, and typing opens it so when `editor.completion.auto` is
  on (`editor.completion.preselect` is a buffer's). Selecting an item
  (`<C-n>`, `<C-p>`, the cursor keys, a click) puts its text in the
  line in place of what was typed, as Neovim's wildmenu inserts the match
  it goes to, and the menu keeps the items it offered for what was typed,
  so `<C-n>` goes on through them. `<Tab>` ends it: the selected item (the
  first when none is) stays in the line and the menu closes.
  `<CR>` with an item selected does the same, and the next `<CR>` runs
  the line; `:w<CR>` writes while the menu merely offers `wall`, since
  nothing selected is nothing in the line. `<C-e>` puts back what was typed and closes the menu
  (`:help 'wildmenu'`); any other key goes on from the line as it reads.

### Schemas

A value's type is one schema language (`model/schema.ts`), the same for a
setting and for a command's flag or argument: `boolean`; `number`
(optionally whole) with optional bounds; `string` (optionally completed
from a set the context knows: files, buffers, Workspaces, commands);
`literal`; `enum`; `list` of one schema; `object` with declared keys, each
optional or not; each with a description and a default. The reading side's
static type comes from the same `as const` declaration (`ValueOf`).

It deliberately has no unions beyond `literal` and `enum`, no patterns or
formats, no maps with free keys, no references between schemas, no
defaults computed from other values, and no constraint between two values
(an argument's or a setting's): such a check is the command's or the
setting's own validation.

## What is not in the table

- The keys of a widget's own list or field (Return in a form, a list's
  `j` `k`): they are the widget's, as a text field's typing is. The one
  picker's keys and a DevHub-drawn field's submit are rows of the table
  (the `picker` and `field` page places, above), the person's to change.
- The keys a terminal program reads: DevHub does not bind into the
  terminal except by `Cmd` chords, which a tmux pane never receives.
```
````
