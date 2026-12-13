# Keys: one table for all of DevHub

Every key DevHub interprets — a `Cmd+Q` chord, `Cmd+[` on DevHub's own
pages, the terminal zoom, and every key of the Editor's Vim — is looked up
in **one table**. There is no second mechanism: the Editor's keymap, the
chords and the history keys are rows of it, and the person changes any of
them the same way (`model/keybindings.ts`).

## The rule

A **binding** is keys, in a place, to a command with arguments:

```toml
[[keybindings]]
keys = "<D-q><D-j>"       # Vim notation, a sequence
in = ["global"]           # one or more places
command = "show_terminal" # a command's name
args = []                 # its arguments, if it takes any
```

- **One table.** DevHub's defaults and the person's `[[keybindings]]`
  (`settings.toml`) are the same table. The person's binding on the same
  keys in the same place **replaces** the default; `command = ""`
  **removes** it. Nothing else is special: no precedence, no `when`
  clauses, no per-surface keymap files.
- **Layers, outermost first.** A key passes main's layer (in front of every
  web contents, `main/shell/keyboard.ts`), which takes the `global`
  bindings and the focused region's; then, in the Editor, its engine, which
  takes its modes' (`editor/core/registry.ts`). The first layer that binds
  a key takes it.
- **A key no binding claims is the focused thing's own**: what a text
  field types, the terminal's program (and its tmux), a web page, an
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

| `in`                                                                          | Where the keyboard is                                         |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `global`                                                                      | anywhere in DevHub's window, a browser tab's page included    |
| `shell` `sidebar` `agents` `conversations` `terminal` `side` `editor` `modal` | that region of the window (`main/shell/keySurface.ts`)        |
| `normal` `visual` `operator` `insert` `replace`                               | the Editor, in that mode (`operator`: after `d`, `c`, `y`, …) |
| `completion`                                                                  | the Editor in insert mode while its completion menu shows     |

`completion` is looked up before `insert` while the menu shows, so a key
bound there is the menu's and keeps its `insert` binding without the menu
(`<Tab>` to `insert:acceptCompletion`: the menu's item while it shows, the
ghost text or a tab otherwise). Neither may bind a prefix of the other's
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
  is said as an error where it was run (the Editor's message line, or a
  notice).

## Your own commands

`commands.ts` in DevHub's config directory (beside `settings.toml`) holds
your commands, in TypeScript:

```ts
import type { ExtensionContext } from "@devhub/api";

export function activate(ctx: ExtensionContext): void {
  ctx.commands.register("copyPathWithLine", async () => {
    const at = await ctx.ui.active();
    if (at === undefined) throw new Error("no file in the Editor");
    const line = at.selections[0]?.startLineNumber ?? 1;
    await ctx.clipboard.write(`${at.file}:${String(line)}`);
  });
}
```

and a binding names one as `user:copyPathWithLine`. It runs as an
extension's `ui` part does: its types stripped, in the sandboxed UI runner,
with the extension API alone and a fixed set of its capabilities (read and
edit the Workspace's buffers, ask and tell, write the clipboard, open a
URL, the Workspace's terminal, read settings): never this Mac's files,
programs or network. A change to the file is taken at once; a file that
does not load, and a command that throws, is said.

## The command line

Every command is also run by name, with one grammar
(`model/commandLine.ts`), the same one a binding's `args` are read by:

```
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
  argument, what it expected, and where (`value: "mac" is not "unix" |
"dos"`). If more than one accepts, the line is refused as ambiguous,
  naming them: no signature has precedence, as no binding has.
- **A command that interprets its own line** is a kind of command, decided
  by its name before the rest is lexed: the Editor's ex commands
  (`:s/a/b/g`, `:g/x/d`, `:normal`, `:w!`) get the line after their name as
  typed. Only such a command declared `range` takes a range (`%`, `5,10`,
  `'<,'>`, read by Vim's addresses), and a name may be abbreviated down to
  its declared abbreviation (`:s`, `:w`).
- **A binding's `args`** are each one token of the same shapes (a flag; a
  JSON value when it starts with `{` or `[`; else a word, blanks and all),
  resolved as a line is.
- **Help** lists the signatures. **Completion** at the caret is the union
  of what the signatures still consistent with the tokens before it
  expect there: after `:set editor.incremental_command ` it offers `""`, `nosplit` and `split`;
  inside an object literal, the keys its schema declares.

### Where it is typed

**One component and one mechanism, wherever a line is typed**
(`editor/page/CommandLine.tsx`): the Editor's `:`, `/` and `?` and
DevHub's `<D-q>:` and a code view's `/` and `?` (an extension page's
`codeView` or `diffView`) open the same thing, and only two things depend
on where it was opened — **where it is drawn** (over the Editor, as VS
Code's Quick Input for `:` and its find widget for `/` `?`; as a sheet for
`<D-q>:`; under the view for a view's) and **what it runs in**
(`LineTarget`: the Editor it was opened in, the view's engine, or none).
A search line shows what it finds as it is typed wherever it runs
(`editor/page/lineSearch.ts`). Nothing else
has a second version: the markup and styles, the font (the Editor's, worn
by the document: `editor/monaco/theme.ts`), the completion menu, the keys
and the table.

- **It is one line of the Editor's own component** (`lineEditor.ts`):
  Monaco and the Vim engine with the person's bindings, opened in insert
  mode. The lines of its kind run before are the lines above it, as in
  Vim's command-line window, so `<Up>` and `k` reach them, `<Esc>` is
  normal mode and `<Esc>` there leaves, `<C-r>` puts a register. Its
  registers and settings are the Editor's it is in; with no Editor, the
  document's (the person's settings, `shell/window/documentLine.ts`).
- **One table** names every command, wherever the line is: DevHub's that
  would do something now (`new_workspace`; a page's `show_page:<owner/repo>`
  and `close_page:…`; an extension's `ext:<owner/repo>:<id>` and its
  `extension_info:` and `extension_log:`; yours, `user:<id>`; a task entry
  on the task in view, `task:<owner/repo>:<id>`; each with the keys in
  effect in its title, `model/commandLineEntries.ts`), and the Editor's (its
  ex commands and the enabled extensions' `:Name`, declared
  `needs: "editor"`). An extension's or your command takes the words after
  its name, as a binding's `args`.
- **Who runs a line is its head's** (`whoRuns`): a line naming DevHub's
  command is read and run by main through `runCommand`, the path its key
  takes; any other line is the Editor's, which reads it (an ex command, a
  range alone, `:!`). Where there is no Editor, such a line is refused
  under the line, saying why (`write はエディタのコマンドです: ここにエディタはありません`);
  never silently dropped. A `/` `?` line is a pattern, always the Editor's.
  What a line DevHub ran says back (`LineAnswer`) shows where the line was
  opened: refused, or a command with nothing to act on now, the line opens
  again with what was typed and why under it; a command's usage
  (`--help`) is the output buffer `:{name} --help` in the Editor, as the
  Editor's own commands' is (`docs/editor.md` "Command output"), and under
  the line in the sheet, which has no buffers.
- **Its own keys** are few, as a list's Return is a widget's: `<CR>` runs
  the cursor's line as it reads, whatever the menu shows, `<C-c>` and
  `<Esc>` in normal mode close it, and `<Tab>` / `<S-Tab>` complete in
  insert mode as Vim's wildmenu does: `<Tab>` opens the menu with its first
  item selected, or selects the next. A paste is one line.
- **Completion is the Editor's**: its one completion menu (Monaco's suggest
  widget, `page/completion.ts`, drawn by the same rules as in a buffer)
  over the line's language features (`lineFeatures.ts`), which answer from
  the one table (`lineCompletion.ts`, `complete`): a command's name, or what
  its signatures expect at the caret. Past the name of a command that reads
  its own line, that command's own completion answers (the Editor's:
  `cmdlineComplete.ts`, files, buffers, settings, an extension's words;
  with no Editor, nothing).
- **Typing never selects.** `<C-n>` (`<C-x><C-o>`) opens the menu with
  nothing selected, and typing opens it so when `editor.completion.auto` is
  on (`editor.completion.preselect` is a buffer's). Selecting an item
  (`<Tab>`, `<S-Tab>`, `<C-n>`, `<C-p>`, a click) puts its text in the
  line in place of what was typed, as Neovim's wildmenu inserts the match
  it goes to (`:help c_<Tab>`), and the menu keeps the items it offered for
  what was typed, so `<Tab>` goes on through them. There is no accepting:
  `:wal<Tab><CR>` runs `wall` with one `<CR>`, and `:w<CR>` writes while
  the menu merely offers `wall`, since nothing selected is nothing in the
  line. `<C-e>` puts back what was typed and closes the menu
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

- The keys of a widget's own list or field (↑/↓ in a picker, Return in a
  form): they are the widget's, as a text field's typing is.
- The keys a terminal program reads: DevHub does not bind into the
  terminal except by `Cmd` chords, which a tmux pane never receives.
