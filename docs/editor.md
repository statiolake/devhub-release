# The Editor: Monaco with DevHub's own Vim

The Editor is a page of a Workspace, separate from the terminal. It has a
Monaco view and a Vim of DevHub's own, a "GUI-era Vim reimplemented". It keeps
Vim's mental model: an ex command line, numbered buffers that do not depend on
windows, windows (splits), and tab pages (each its own layout of windows:
here the tabs of the Workspace's layout tree, which the windows are places
of). It does not try to cover every Vim feature. Where a modern reading is
better, it takes that one. The main case is **multiple cursors**, which are
part of the core: every motion, operator and text object applies once per
cursor, and registers, `.`, undo and counts each have a stated rule for N
cursors ([Multiple cursors](#multiple-cursors)). Why it is so is in
[decisions/editor.md](decisions/editor.md).

Language servers, inline completion (Copilot) and extensions run in an
extension host beside the page: [`language-servers.md`](language-servers.md),
[`copilot.md`](copilot.md) and [`extensions.md`](extensions.md). The Editor is DevHub's only editor: `nvim` is an ordinary
program in a Workspace's terminal. Every file DevHub opens — レビュー's
エディタで開く, `devhub <file>`, a conversation's file link, an
escalation's — opens here ([Opening a file from
outside](#opening-a-file-from-outside)).

## The design, in one table

| Question                             | Answer                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where the Vim lives                  | `apps/desktop/src/editor/core/`: pure TypeScript with no DOM, no Monaco and no Electron (checked by a test). It works through two interfaces, `TextBuffer` and `WindowView`, so every feature can be tested in vitest against fakes                                                                                                                                              |
| Whose text buffer                    | **Monaco's `ITextModel`**, with no DevHub copy. The engine's `TextBuffer` is a slice of `ITextModel`: the same names, 1-based line and column, `pushEditOperations` batches and version ids. A string buffer with the same semantics backs vitest, and one contract suite runs against both                                                                                      |
| What Monaco is                       | The view and the text model: one `ITextModel` per buffer and one `IStandaloneCodeEditor` per window. It owns no keys, no command line, no widgets and no menus                                                                                                                                                                                                                   |
| Who receives keys                    | One capture-phase `keydown` listener on the page sees every key before Monaco does. The engine takes every key except an IME composition. An unknown key is swallowed and never reaches Monaco                                                                                                                                                                                   |
| How keys are named                   | By the character they produce (`KeyboardEvent.key`), in Vim notation (`j`, `<C-w>`, `<D-s>`, `<Esc>`), the one notation of every binding (`model/vimKeys.ts`, `keybindings.md`): never the physical key                                                                                                                                                                          |
| Customising keys                     | The one key table of `keybindings.md`: the person's `[[keybindings]]` in the Editor's modes (`normal`, `visual`, `operator`, `insert`, `replace`) replace or remove the registry's keys and add their own (`Registry.withBindings`). Monaco's keybinding service is not used                                                                                                     |
| DevHub's chords                      | `Cmd+Q …` and the other `global` and `editor`-region bindings are taken by main's layer, in front of the page (`keyboard.ts`). The page never sees them                                                                                                                                                                                                                          |
| IME                                  | Monaco is created with `editContext: false` (it uses a textarea). Outside insert and replace mode the textarea is `readOnly` + `domReadOnly`, so the OS gives keys to DevHub and not to the input method. A commit that still arrives outside insert mode is used only as a character argument (`f` `t` `r` `m` `"` `@` `q`) and is otherwise dropped                            |
| Multiple cursors                     | A `CursorSet` (one primary cursor plus others) in the core state. Rules for each command kind are in [Multiple cursors](#multiple-cursors)                                                                                                                                                                                                                                       |
| Undo                                 | The model's undo stack. Each command is one undo step across all its cursors. Undo puts back the cursors the change started from                                                                                                                                                                                                                                                 |
| Registers                            | Each register holds one value per cursor and a type. `"+`/`"*` are the system clipboard                                                                                                                                                                                                                                                                                          |
| Search                               | The engine searches with JavaScript regular expressions. Monaco only draws the highlights                                                                                                                                                                                                                                                                                        |
| Command line, messages, status lines | Drawn by DevHub's own components in VS Code's look, not Monaco widgets                                                                                                                                                                                                                                                                                                           |
| Buffers, windows, tab pages          | DevHub's own pure model (`editor/session/`) of buffers and windows; a window is a place of the Workspace's layout tree, which keeps where it is and the tabs. Monaco editors are created to match it                                                                                                                                                                             |
| Files                                | Read and written on the Workspace's machine through its `Runtime` (this Mac, an SSH host). Every write checks a hash first. When a file changes on disk, an unmodified buffer reloads and a modified one is marked as a conflict                                                                                                                                                 |
| Display geometry                     | The engine works on model positions only. Wrapping and layout are the view's, reached through a `View` interface (model↔view positions, view-line ranges, the visible rows, x of a position, position at an x). curswant is a **pixel x**, not a column, so vertical moves do not drift with proportional fonts. How it wraps depends on the size ([Large files](#large-files)) |
| Bundling                             | `monaco-editor` 0.58.0 ESM, bundled by Vite, with `editor.worker` through `?worker`, served from `devhub-app:` under a page CSP. No CDN and no AMD loader ([Bundling](#the-view-monaco))                                                                                                                                                                                         |
| Placement                            | A region of the window's one document per Workspace (`data-region="editor"`), laid at its place in the Workspace's layout tree, a pane like any other, brought with `Cmd+Q Cmd+E`. Each of its windows is a place of that tree ([decisions/layout.md](decisions/layout.md))                                                                                                      |
| LSP, extensions                      | [`language-servers.md`](language-servers.md), [`extensions.md`](extensions.md), [`copilot.md`](copilot.md) and [`container-workspaces.md`](container-workspaces.md) (a container as the toolchain)                                                                                                                                                                               |

## Where it lives

### The page

The Editor is a region of the window's one document
(`docs/window-and-pages.md`), mounted by `mountEditor`
(`src/editor/page/mount.tsx`) into its region's element
(`shell/window/ShellDocument.tsx`). Monaco, about 2.8 MB of script, is a
chunk of its own, loaded when the first Editor region mounts:

- Its half of the one bridge is `ShellBridge.editor(instance)`, declared in
  `ipc/editor.ts` (`EDITOR_CALLS`) and, its files and file tree,
  `ipc/editorFiles.ts` (`EDITOR_FILE_CALLS`), and bound to the region's
  instance id by the preload (`src/preload/shell.ts`). The preload is what enforces the contract
  (`docs/window-and-pages.md`, "The pages").
- One region per Workspace shown most recently, made when its Editor is first
  shown or, before that, a second after the Workspace on screen has come to
  rest, so the first file or file tree opened finds it there as every later
  one does (`PagePublication`, `EDITOR_AHEAD_MS`); kept like a terminal's
  region while it lives ([Pages kept](#pages-kept)).

**The slot: a pane of the Workspace's tree**
([decisions/layout.md](decisions/layout.md)). The Workspace's pages are the
panes of its one layout tree — its terminals, Agents, browser tabs, pages
and Editor — and the Editor's region is laid at its place there
(`windowLayout.ts`, `livePages.ts`). Owned by its place: it is made
for a place (`Cmd+Q Cmd+E`, `show_editor`, or the picker's "new エディタ"),
never shown twice, and closing its pane ends that place's Editor while the
buffers stay the Workspace's ([Pages kept](#pages-kept)). `keyboardChild`
gives it the keys at its place once its region is in the window.

### Where a file opened from outside goes

A file opened from outside a window's own commands — not `:e`, `:b`, a
picker or a jump, which are the window's — goes where Vim and nvim-tree
put it. An Editor window is one page that shows its buffers in turn:
showing another there is that page's own doing, as `:e` and `gd` are,
not a page put in its pane's place. No other page (the tree, a result
list, a preview, the LSP trace, a browser, a terminal) is ever replaced
(`docs/decisions/layout.md`, "A pane's page is never replaced").

One mechanism decides it for every route: the page's `openOutside`
(`page/openOutside.ts`) names the window, and the session's `openChosen`
(`session/open.ts`) decides where in it or beside it.

- **The window.** The Editor window last used
  (`EditorController.textWindow`: the one that had the keys last and shows
  a file or an untitled buffer, back past the tree, a list, a preview and
  any pane that is not an Editor window, within the tab on screen), else
  the current window when it is an Editor window. A drop names the window
  under the pointer instead.
- **In it.** The window switches its buffer (an empty untitled buffer is
  taken in place), the file it showed stays its alternate, and the open is
  a jump there: `CTRL-O` comes back. Another window showing the file
  already does not change that: it opens in this window too, as Vim's
  `switchbuf` default (`uselast`).
- **With no Editor window in the tab:** the window that shows the file
  already, else a new window beside the window the route names (right of
  it, above a result list), else a new tab.
- **The keys** go to that window when a person's act opened it; a click
  in the tree, a server that does not ask for them (`takeFocus`) and an
  Agent's open leave them where they are.

| Route                                                                                                          | The window                                           | With no Editor window                                                                    |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| The file tree (`<CR>` `o` `l`, a click; `<C-v>` `<C-x>` split it)                                              | last used                                            | right of the tree                                                                        |
| `<CR>` on a result list (grep, `gr`'s list, diagnostics), as Vim's quickfix                                    | last used                                            | above the list                                                                           |
| A link in a preview                                                                                            | last used (the preview stays)                        | right of the preview                                                                     |
| A language server's `window/showDocument`                                                                      | last used (the one that asked, when it has the keys) | right of the current window                                                              |
| A file dropped on an Editor window                                                                             | that window                                          | —                                                                                        |
| A file dropped on a list, a preview or the LSP trace                                                           | none (never replaced)                                | right of it                                                                              |
| Main's opens (`devhub <file>`, a link, an Agent's `devhub <file>`, an extension's `editor.open` with no split) | last used                                            | right of the current window; main makes an Editor pane first when the Workspace has none |

`gd`, `<C-]>`, `CTRL-O` and a picker's row are a window's own commands
(`openPath`, `jumpTo`): in that window already. An extension's
`editor.open` split or tab, `devhub --wait` (a tab of its own) and a file
opened over a terminal (`pane … --over`) are new windows as asked.

### Opening a file from outside

Main hands a file to a Workspace's Editor; it never edits the page's
session. `PagesShown.showWorkspacePage` puts the Editor on screen and
`CliOpens.handToEditor` hands the file over (`main/editorHost/opens.ts`,
`editor/page/opens.ts`):

- **Where.** The Workspace's Editor at its pane, the keys in the Editor,
  the Workspace selected — where every Workspace page is shown
  (`TreeLayout.show`, the one rule): its pane, else a new one right of the
  pane with the keys. Nothing is refused for want of an Agent. The
  Orchestrator row's Workspace is no exception: its files open in an
  ordinary tab of it (`docs/orchestrator.md`).
- **The bridge.** `EditorHost.open(workspaceId, EditorOpenWire, marker?)`.
  An open is held for its Workspace until the page takes it: the first open
  is what creates the page, before it has a session. The page listens to
  `onEditorOpen` once its controller exists, then asks for the held ones
  with `takeEditorOpens`; main sends every later open to that page at once.
- **The open.** In the Editor window last used, which switches its buffer
  ("Where a file opened from outside goes", `openOutside`; an extension's
  split or tab is a new window as asked), at the 1-based line and column
  (`Pos`), clamped to the text once it is read; a selection with an
  end (a link to lines 10–20) is selected, the cursor at its start: visual
  mode, linewise for whole lines. The page takes the focus, and main
  puts the window's keys in it (`showWorkspacePage` with `focus`): from
  a terminal pane that had them, and when the page is made for the open,
  as soon as it has loaded.
  The `devhub` command raises DevHub when
  another app is in front (`ShellWindow.raise`), as any `devhub` command
  line does: it is the person's own command.
- **An Agent's open** (`devhub <file>` without `--wait` run in an Agent's
  pane: its `DEVHUB_ORIGIN` names the Agent, `askingAgent`) takes nothing
  of the person's keyboard: main shows the Editor's pane without
  the focus, selects nothing, does not raise DevHub, and the wire says
  `focus: false`, so the page opens the file without moving its keys (a
  new tab it makes, with no Editor window to open in, does not take them
  either). A `--wait` is someone waiting on the person's edit: it is shown
  as ever.
- **`devhub --wait`.** The open goes to a tab of the Workspace's tree of
  its own (`tab: true`, `pane tab new`), so `:wq` closing its place leaves
  the person's places as they were. An open with no Editor window at all
  goes to a new tab the same way. The page follows the file from when a
  window shows it until no window does or its buffer is unloaded or wiped
  (`:q`, `:wq`, `:x`, `ZZ`, `:bw`) and says so once (`tellEditorClosed`); main removes the wait marker on the
  Workspace's machine, and the waiting `devhub` returns. A page loaded
  again is told the files still waited on (`EditorOpensWire.waited`). A page
  that goes — its Workspace closed — ends every wait it held.

### Files dropped on the Editor

Each Editor window is a page, and takes a drop as the document's one drop
router hands it ([page-drops.md](page-drops.md); `page/drops.ts`,
`editorWindowDrop`, declared under the window's page key while it is
drawn). A file dragged from Finder (any app that hands over files), or a
row dragged from the file tree, and let go on the Editor opens **as it is,
in the Editor window it was dropped on** — never a copy (`session/drop.ts`,
"Where a file opened from outside goes"):

- **On an Editor window** (its text or its title): it shows the file, as
  `:e` would (a jump there), and takes the keys. The open is the one road
  every open from outside takes (`openOutside`), the same as `:e /abs/path`:
  no road of its own. **Near a side of it** (outside the middle third each
  way, as for a dragged pane) it opens in a new window on that side, whose
  half is what the drop mark outlines.
- **On a result list, a preview or the LSP trace**, pages never replaced:
  the window that shows the file already is gone to,
  else it opens in a new window right of the one dropped on.
- **Several files**: the first so; the others become listed
  buffers, read when first shown (as `:badd`): `:ls`, `:bn` and the buffer
  picker reach them.
- **On the file tree** nothing opens: it behaves as Finder and VS Code's
  Explorer (`page/fileTree/tree.ts`, `dragOver`,
  `dropped`). Files from the OS are **copied** into the folder under the
  pointer (a folder row; a file row's folder; below the rows, the root), as
  a file manager copies across disks, and a row of the tree dragged onto a
  folder is **moved** there, **copied** with the platform's copy modifier
  (Option on the Mac, Control on Windows and Linux: `copiesOnDrop`). While
  dragging, the folder that would take it wears the drop mark and the row
  dragged is dimmed. A name the folder already has gets a free name
  (`a copy.txt`), never overwritten; a folder never goes into itself. A
  move carries the open buffers of what moved, as a rename does. The file
  operations have no undo. A Workspace on another machine cannot take this
  Mac's files: the window's page notice says so.
- The status line takes nothing; the tree's tab strip is not the Editor's.
- **A folder** is not opened: `フォルダは開けません: lib` at the cursor of
  the window it was dropped on (the feedback's "where it happened"); files
  dropped with it still open.
- **A file outside the Workspace folder** opens, as `:e /abs/path` does.
- **A Workspace on another machine** (SSH, Tailscale) cannot open a path of
  this Mac: the window's page notice says so (`このワークスペースは <host>
にあるため、このマシンのファイルは開けません`; the paths in its detail), and
  nothing else is done. The page knows from `EditorStartWire.remote`. A
  row of its own file tree is on that machine, and opens.
- **While dragging**, the window that would take the drop wears the
  router's drop mark (`.drop-mark`); over a place that takes nothing
  the pointer says so. A drag of paths is never typed into the buffer (the
  router takes it before `monaco/input.ts`) and never navigates the page.

The path is this Mac's, read in the preload with Electron's
`webUtils.getPathForFile` (`ShellBridge.pathForFile`; a `File` has no
`path` of its own since Electron 32). The Electron suite drops real files
through Chromium's own drag path (CDP `Input.dispatchDragEvent` with
`files`); a drag from Finder itself is not run there.

### The code

```
apps/desktop/src/editor/
  core/            pure: no DOM, no monaco-editor, no electron, no node:*
    types.ts         Pos, Range, TextEdit, Cursor, CursorSet, Mode, Key, RegisterValue
    text.ts          graphemes, word classes by script
    buffer.ts        TextBuffer: a slice of ITextModel (the only way to read or change text)
    stringBuffer.ts  the vitest double, ITextModel semantics over an array of lines
    view.ts          WindowView (interface) — what the engine asks of a window on screen
    cursors.ts       normalise / merge / clamp / map through edits
    keys.ts          Vim key notation: parse, print, compare
    parser.ts        the pending-key grammar (register, counts, operator, motion, text object, char arg)
    modes.ts         the mode machine
    registry.ts      defineMotion / defineOperator / defineTextObject / defineAction /
                     defineInsertAction / defineEx / defineOption, and the table of the entries
    entryKeys.ts     a key of an entry's: its notation, platforms and modes
    keymapTables.ts  the keymap built from the entries, checked, and looked up
    personBindings.ts  the person's bindings put in it, or why one is not
    context.ts       CommandContext: everything a feature file may use (frozen)
    change.ts        one command = one transaction: per-cursor edits, undo group, cursors after
    registers.ts     the register store
    repeat.ts        last change, `.`, insert log, macro recording
    engine.ts        Engine: handleKey / handleCommit / handleViewCursors; wires the above
    engineCore.ts    the engine as what it runs sees it, and what engines share
    execute.ts       a resolved command run through its registry entry, by its kind
    commandTargets.ts  what an operator covers at each cursor
    run.ts           one command's context, and what it collected applied
    services.ts      what an engine is given besides its text and view; what engines share
    createEngine.ts  an Engine wired to a registry and its services
    motions/*.ts     one file per motion family, each registering itself
    operators/*.ts
    textObjects/*.ts
    actions/*.ts     normal / visual commands that are not operators (x p J …)
    insert/*.ts      insert-mode keys
    ex/parse.ts      a line's commands: `!`, register, count, argument, `|`
                     (its range and name: `model/lineHead.ts`)
    ex/lastSubstitute.ts  what `:s` keeps for `:&`, `:g` and a range's `\&`
    ex/commands/*.ts one file per ex family
    options/*.ts
    *.testKit.ts     what the tests drive: FakeView, the cursor notation, `vim("…").keys("…")`
  session/         pure: buffers, windows, the pane commands they send, `:q` rules
  monaco/          the adapter: MonacoBuffer, MonacoView, key interception, IME, theme;
                   load.ts (the one import of monaco-editor), options.ts (creation options)
  page/            the page: React chrome, windows at their places, status lines, command input, messages
    controller.ts    the session, what follows each command, and the wiring of the parts below
    lineOwner.ts     the command line: which is open, whose the keys are, who runs it
    heldTyping.ts    what is typed at a file still being read, until its text is there
    pageFloat.ts     the float over the text: which is open, where, and when it closes
    pageClipboard.ts  the `+` register: the system clipboard as the engines read and write it
    bufferTexts.ts   the loaded buffers' text models: made, replaced, changed from outside, gone
    bufferFiles.ts   the buffers' files: read, written, followed, and what is said when that fails
    editorPersistence.ts  the session saved, the modified buffers' backups, and both put back
    windowPlaces.ts  the layout tree's places of the windows, and the window last used
    pageChrome.ts    what the status lines, the question and the float show
    diagnosticsDrawn.ts  markers, signs and virtual text
    hosts.ts         the extension hosts: their ends, the documents they are sent, what is asked of them
    hostAnswers.ts   several servers' answers as one
    hostStanding.ts  how each server stands for a buffer: `:lsp info` and the status bar
    hostDocuments.ts  what the extension hosts and the broker know of the buffers
    editorWindows.ts  the windows as drawn: an editor and its engine each, made and gone with its place
    windowViews.ts   each window's view state while it has no editor
apps/desktop/src/main/editorHost/   main: files, watches, `:!` on the Workspace's machine
```

`core/` and `session/` import only each other and `src/model/` helpers
that are pure already. `editor/core/purity.test.ts` reads every import under
them and fails on `monaco-editor`, `react`, `electron`, `node:`, `document`
and `window`, as `styles/siblingRules.test.ts` reads stylesheets.

**Registration is a glob, not an index.** `registry.ts` loads its feature
folders with
`import.meta.glob("./motions/*.ts", { eager: true })` (and the same for every
other folder). Vite and vitest both support this. Each feature file calls
`defineMotion({...})` at module level. A new motion is therefore a new file,
and no shared list is edited.

## The core model

### Text and positions

**There is no text buffer of DevHub's own.** In the app, each buffer's text
is Monaco's `ITextModel` (its piece tree), and nothing else holds it.
`TextBuffer` is therefore a narrow slice of `ITextModel`, with the same
names, the same 1-based line and column positions (UTF-16 columns), the same
batched `pushEditOperations`-style edits and the same version ids. The
adapter `MonacoBuffer` is almost a pass-through. The test double,
`StringBuffer`, is a plain array of lines that follows `ITextModel`'s
semantics for exactly this slice. One contract suite
(`core/bufferContract.suite.ts`) runs against both in vitest, the adapter
over a real `ITextModel` under jsdom. It covers edit ordering, cursor computation, version ids and undo/redo
restoring cursors, so the two always behave the same.

```ts
/** Monaco's IPosition / IRange: 1-based lineNumber and column (UTF-16), end exclusive. */
interface Pos {
  readonly lineNumber: number;
  readonly column: number;
}
interface Range {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
}
/** Monaco's IIdentifiedSingleEditOperation, the fields the engine uses. */
interface TextEdit {
  readonly range: Range;
  readonly text: string;
}

interface TextBuffer {
  // a slice of ITextModel, same names
  readonly id: BufferId;
  getVersionId(): number;
  getAlternativeVersionId(): number; // equal again after undo back = not modified
  getLineCount(): number;
  getLineContent(lineNumber: number): string;
  getLineMaxColumn(lineNumber: number): number;
  getValueInRange(range: Range): string;
  getValue(): string;
  getEOL(): "\n" | "\r\n";
  getOptions(): IndentOptions; // tabSize, indentSize, insertSpaces (editor.tab_width, indent_width, insert_spaces)
  updateOptions(o: Partial<IndentOptions>): void;
  /** As ITextModel.pushEditOperations: edits in the coordinates before any of them, applied
   *  as one batch; the computer is given the inverse edits and returns the cursors after. */
  pushEditOperations(
    before: CursorPlaces,
    edits: readonly TextEdit[],
    cursorsAfter: (inverse: readonly TextEdit[]) => CursorPlaces,
  ): void;
  pushStackElement(): void; // close the current undo group
  /** The cursors the undone change was made from, or undefined if nothing to undo. */
  undo(): CursorPlaces | undefined;
  redo(): CursorPlaces | undefined;
  /** As onDidChangeContent: versionId and changes in order — LSP's incremental didChange. */
  onDidChangeContent(listener: (e: ContentChange) => void): Disposable;
}
```

A buffer keeps cursors as `CursorPlaces` (head and anchor, in normal form,
and the primary), not as `CursorSet`: curswant (`wantX`) is the engine's
alone, so after `u` the engine sets it again from where each cursor lands.
`core/buffer.ts` states the whole contract; what it pins down beyond
the names is Monaco's own behaviour, measured against a real `ITextModel`:

- Edits that touch (two inserts at one place land in the order given) are
  fine; edits that overlap, and ranges that are not valid (Monaco would
  clamp them), throw and change nothing.
- The inverse edits are in the order given unless two ranges touch, then in
  buffer order. A thousand edits or more become one (Monaco's
  `_reduceOperations`).
- A batch's content event fires _after_ the cursors-after computer.
- A batch of empty inserts changes nothing and makes no undo group.
- The indent size follows the tab size until it is set (Monaco's
  `indentSize: "tabSize"`, Vim's `sw=0`).

`MonacoBuffer` passes `pushEditOperations` through, translating
`CursorPlaces` to `Selection[]` with the primary first, and back sorted by
head. It passes the whole contract in vitest under jsdom against a real
model (`monaco/buffer.test.ts`, through `monaco/load.ts`). What it does:

- Check ranges, overlaps and the cursors itself before calling Monaco, which
  pushes an undo element before it finds an overlap.
- Catch a throw from the cursors-after computer and rethrow it after the
  call: Monaco catches it and reports it as an unexpected error.
- Not pass a batch of empty inserts on (an undo of it could not report its
  cursors).
- Read the cursors an `undo`/`redo` restores from the model's internal
  content event (`model._eventEmitter`, `rawContentChangedEvent.resultingSelection`),
  inside the synchronous `model.undo()`; the public `onDidChangeContent`
  does not carry them. Like the view's `coordinatesConverter`, that internal
  use belongs in one file. An undo whose changes cancel out fires no event:
  it is gone over to the step before.
- Monaco's own typing in insert mode marks auto-indent whitespace, which a
  later batch may trim (`trimAutoWhitespace`); the contract does not cover
  edits Monaco makes itself. An edit that is not the person's (an Agent's, a
  language server's, a reload) trims none (`setAutoIndents`).

Graphemes and
word classes come from `text.ts` (`Intl.Segmenter`, plus classes by
script: kanji, hiragana, katakana, full-width, CJK punctuation, hangul,
emoji, blanks, and everything else). So `w b e ge iw aw` stop
where the script changes (`漢字` and the `かな` after it are two words).

**Caret rule.** Every cursor sits on the start of
a grapheme. In normal mode it is never past a line's last grapheme, except
on an empty line; in visual mode it may also be on the line end (`v$`, which
covers the line end); in insert and replace mode it may be anywhere up to
the line end. Outside visual mode a cursor has no selection (its anchor is
its head). `cursors.clamp` enforces this after every
command and after every cursor position the view reports (a click). Monaco is
never patched for it, because outside insert mode the carets on screen are
DevHub's ([The view](#the-view-monaco)).

### Cursors

```ts
interface Cursor {
  readonly head: Pos; // where the cursor is
  readonly anchor: Pos; // == head outside visual mode
  /** curswant as a horizontal visual x in pixels (from View.xOf), or "eol" after `$`. */
  readonly wantX: number | "eol";
}
interface CursorSet {
  readonly cursors: readonly Cursor[];
  readonly primary: number;
}
```

After every command the set is normalised (`cursors.normalise(set, mode)`):
sorted by head, and cursors that cover the same text merged. A cursor covers
its grapheme, a selection every grapheme from one end to the other
(inclusive), and in `visualLine` mode whole lines, so equal heads merge in
normal mode, overlapping selections in visual mode and selections on one
line in visual line mode; selections that only touch stay apart. A merged
cursor covers what its cursors covered together and takes the primary's
direction and curswant when the primary is among them (the first's
otherwise), and the primary is the cursor it was merged into.
`cursors.mapPos` / `mapThroughEdits` move every cursor, mark and jump
through a batch of edits: an edit before a position moves it, one after it
leaves it, a position moves past text inserted exactly at it (`"right"`
gravity, the default, as Neovim's extmarks) or stays before it (`"left"`), and a position
inside replaced text goes to the start of the new text and is reported
`deleted` (so a mark can go with its line). Mapping does not normalise;
`clamp` after it does. `forEachCursor` and `moveCursors` run a function at
every cursor: `undefined` is a failure at that cursor, which stays where it
is, and the result says whether it failed everywhere.

**curswant is a pixel x, not a column.** This is a reinterpretation for
proportional fonts, which the design assumes. `j` / `k` (and `gj` / `gk`, `H`
`M` `L`, `CTRL-D` …) keep the cursor at the same visual x (`View.xOf` /
`View.positionAtX`), so a vertical move does not drift through a line of
narrow and wide glyphs. A horizontal motion sets `wantX` again from where the
cursor lands. `$` sets `"eol"`. A curswant that is a screen column rather
than a place on the line, `{N}|` (Vim keeps N even past the line's end), is
`(N - 1) * View.cellWidth()`: N cells of the font's half-width character.
With a monospace font this is Vim's column rule: the fake view measures one
unit per cell and a tab to 'tabstop'.

### Modes

`normal`, `insert`, `replace`, `visual`, `visualLine`, `visualBlock`.
Operator-pending is a state of the parser, not a mode. The command line is a
state of the page. There is **one mode per editor session**: it is the
current window's. Moving to another window ends visual and insert mode in the
window you left, as in Vim.
The mode machine is a pure transition table
(`modes.ts: transition(mode, event) → mode`). `<Esc>` cancels one thing at a
time, in this order: a pending command, then the visual mode, then the extra
cursors. Pressed again it does nothing and does not beep.

### Keys and the pending-key parser

The engine takes `Key` strings in Vim notation. The adapter makes them from a
`keydown` (`src/editor/monaco/keys.ts`: `<C-…>`, `<M-…>` when `[terminal]
mac_option_is_meta` says so, `<D-…>` for Cmd, the named keys, `<lt>`). The key
names live in `src/editor/core/keys.ts` (`KEY_NAMES`, `CHAR_NAMES`).

Every `Key` is in one **canonical form** (`keys.ts`; a registry entry with
another spelling throws): a plain character is itself (`" "`, `<`, `|`, not
`<Space>`, `<lt>`, `<Bar>`); modifiers come in the order `D-` `C-` `M-` `S-`
(`<D-S-z>`, `<D-M-Down>`, `<C-S-a>`, `<S-Tab>`); a letter under a modifier
is lower case with Shift said as `S-`, except that under `C-` alone case
means nothing, as in Vim (`<C-A>` is `<C-a>`). `<Char>` is a pseudo-key
that names insert mode's typing entry and is never pressed. `<Commit>` is
another: the entry bound to it in insert or replace mode runs after an IME
commit that Monaco has typed before each cursor, with the text as its
character (replace mode's overwrites what follows; insert mode has none).

The grammar is Vim's:

```
command   := ["x] [count] ( action | motion | operator [count] ( motion | textobject | operator ) )
           | ["x] [count] ( operator forced-motion motion )          (dv dV d<C-v>)
textobject:= ( i | a ) object
char-arg  := the next key or committed text, for f t F T r m ' ` " @ q and similar
```

`parser.ts` is a reducer, `(state, key) → { state, run?: Command, error? }`.
The count and the register may come in either order (`"a3dd`, `3"add`), and
the two counts multiply (`2d3w`). The parser looks keys up in the keymap
(below). Because the built-in keymap is prefix-free in every mode, no
timeout is ever needed (a test checks this). A key that matches
nothing cancels what is pending, as in Vim.

The parser owns only the grammar's own keys, and no entry may claim them:
the digits (`0` only inside a count), `"` before a command, and, while an
operator waits, `v` `V` `<C-v>` (forced motions) and `i` `a` (text objects;
also in visual mode). `<Esc>`, `<C-[>` and `<C-c>` are the engine's in
every mode. Besides motions, text objects, operators and actions, a key can
be bound to an **alias**, keys parsed in its place with the count and
register kept (`x` is `dl`, `D` is `d$`), and an operator-pending entry can
continue an operator's keys (`ds`, `ys`, and the doubled `dd` `gUU`). A
command line (`:`, `/`, `?`, also `d/foo<CR>`) is a pending state too: the
page types it and hands the line back (`Engine.handleLine`).

**A command that throws** (a bug, or a model that went away) leaves the
engine in plain normal mode, with nothing pending, no selection and the undo
group closed; the error is shown as the message and then **rethrown**, so
the page reports it and a test fails: an anomaly is never swallowed.

### The registries

Every command kind is a table entry, exported by a feature file
(`core/registry.ts` has every field, `core/context.ts` every context):

```ts
export const wordForward = defineMotion({
  id: "wordForward", keys: ["w"], type: "exclusive",   // | "inclusive" | "linewise"
  jump?: boolean,                       // the jump hooks hear it ('' and the jump list)
  wantX?: "set" | "keep" | "eol",       // curswant after it (j k keep it, $ is eol)
  absolute?: boolean | (count) => boolean,  // G gg {N}% H: the primary alone, cursors collapse
  chars?: 1, line?: "/",                // character arguments (or ({ recording, chars }) => n); a command line
  run(ctx: MotionContext, cursor: Cursor, count: number): Pos | MotionResult | undefined,
});
export const paren = defineTextObject({ id: "paren", keys: ["(", ")", "b"],
  run(ctx, cursor, count, kind: "inner" | "around"): TypedRange | undefined });
export const del = defineOperator({ id: "delete", keys: ["d"], repeatable?: true,
  charsAfterTarget?: 1,                 // ys{motion}{char}; a number or ({ recording, chars }) => n
  run(ctx: ChangeContext, targets: readonly OperatorTarget[]): void });  // one per cursor
export const put = defineAction({ id: "put", title: "カーソルの後に貼り付ける",
  english: "Put After Cursor", keys: ["p"], modes: ["normal", "visual"],
  repeatable: true, run(ctx: ChangeContext, count: number) });
export const x = defineAlias({ id: "deleteChar", title: "カーソル位置の文字を削除",
  english: "Delete Character", keys: ["x"], to: "dl" });
export const cw = defineInsertAction({ id: "deleteWordBefore", keys: ["<C-w>"], run(ctx: InsertContext) });
export const s = defineEx({ name: "substitute", abbrev: "s", range: true, bang: false, bar: true,
  args: "raw", complete?: "file" | "option" | "buffer", run(ctx: ExContext, cmd: ExCommand) });
export const ic = defineOption<boolean>({ name: "ignorecase", short: "ic", type: "boolean",
  default: false, scope: "global" });
export const marks = defineHook({ id: "marks", on: "bufferChange", run(ctx, event) });
const lastFind = defineState({ id: "find.last", scope: "engine", init: () => undefined });
```

Any keyed entry can be bound only while a boolean option is on or off
(`when: { option: tildeop, is: true }`), the one way two entries share a
key. `builtins.ts` loads the folders with `import.meta.glob`; a loaded file
must export at least one entry and nothing but entries, state and
functions: the lint says so too (`eslint.config.js`), before an Editor does.
The registry checks its keymap when it is made: canonical keys,
no key claimed twice in a table, prefix-free tables, none of the grammar's
keys.

Motions, text objects and operators are separate entries, so `d` composes
with every motion and text object, whatever its file. A motion sees the operator waiting for it
(`MotionContext.operator`), which is where Vim's own special cases live
(`cw` is `ce`, `dw` stops at the end of a line, `dl` may take the last
character). `ChangeContext` is the only object that can edit. It collects
edits for each cursor, in the coordinates before the command, and hands
them to `change.ts`, which applies them in one `pushEditOperations` and one
undo group; the command places each cursor in the coordinates before (a
position, or a line and a curswant x, `dd` keeping the column), or from
the text after (`AfterEdits.rangeOf` an edit: `p`, `J`, `>`). How an
operator's targets are made from a motion (`:help exclusive-linewise`, the
forced motions) is `targets.ts`.

**Character arguments of variable length.** `chars` (and an
operator's `charsAfterTarget`) may be a function of the characters typed so
far (`{ recording, chars }`): the parser asks it again after each one and
waits while fewer were typed (`parser.ts` `CharsNeeded`). vim-surround's
`ds2(` and `ds (` take one more after the count or the blank, and its tag
(`ysiwtdiv>`, `cs"tem<CR>`, `csttdiv class="x"<CR>`) is character
arguments up to `>` or `<CR>`, not a command line: what `.` and a macro
repeat holds the tag, so they never ask again, and no line reader (the page,
the harness, `feedKeys`) has to know that `>` ends it. What that gives up
against vim-surround's `input("<")`: no prompt is drawn (the keys show in
the pending keys), `<BS>` in the tag cancels the command, and `T` takes
the tag `ds` / `cs` removed last with what is typed after it appended (as
`input()` with a default, but not editable). An operator's own context
has its own characters (`ysf,)` gives `ys` `)`, its motion `,`). The
doubled operator's target says so (`OperatorTarget.doubled`), apart from a
linewise motion's or text object's of the same shape (`yss` is
characterwise from `^` to `g_`, `ysip` linewise).

### Actions on the command line

Every action and alias is also a command of the one command line
(`docs/keybindings.md` "The command line"), named as a binding names it:
`action:<id>` (`action:foldOpen`, `action:hover`) and `alias:<id>`
(`alias:deleteChar`). Its title and English name are its entry's own
(`defineAction` and `defineAlias` take `title` and `english`, as
`defineEx` does), so the line, its completion and `--help` say what the
entry says, and an entry with none does not typecheck. The line lists
them with the keys their entries are bound to now.

- **It runs as its key would, in the mode the line was opened in**
  (`ex/parse.ts` `readExLine`, `ChangeContext.runEx`): through the
  parser (`parser.ts` `pressAction`), so one that takes characters (`q`,
  `@`, `m`, `r`, `ds`) waits for them as after its key, one that takes a
  line opens it, `.` repeats what it changed, and an alias types its keys
  as DevHub's own. From visual mode `:` keeps the selection for it (the
  line starts with `'<,'>`, and visual mode is not left), so
  `'<,'>action:visualOtherEnd` acts there; a count before `:` (`3:`, the
  line `.,.+2`) is its count. No other range, and no argument, is taken
  (E481, E488).
- **One of another mode's is disabled**: an action bound in visual mode
  only (`action:visualOtherEnd`) is a disabled item on a line opened in
  normal mode, and one of normal mode's on a line from visual mode, its
  details saying why; run all the same, it is refused saying so
  (`registry.ts` `actionRefusal`). Where there is no Editor every one is
  disabled, as the ex commands are.
- **Not on the line**: `action:exCommandLine` (`:` itself: from the line
  it would only open the line again; `NOT_ON_THE_LINE`,
  `model/commandLineEntries.ts`); the motions, text objects and operators,
  which are the key grammar's parts (a target, or what waits for one),
  not acts of their own (the shifted and CTRL cursor keys too, which are
  more keys of the motions they stand for); insert mode's actions (`defineInsertAction`),
  which act on what is being typed, where no line is open (`<C-o>:` runs
  the line in normal mode); and a code view's (`view/mode.ts`), whose
  registry has no `:`.

## Multiple cursors

Multiple cursors are part of the state, not a mode, and every command runs
over the whole `CursorSet`. With one cursor, every rule below is exactly
Vim's.

| What                                 | Rule with N cursors                                                                                                                                                                                                                                                              |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Motion                               | Runs at each cursor. If it fails at one cursor (`fx` with no `x` on that line), that cursor stays where it is. The command fails (aborts a macro, no `.` record) only if it fails at **every** cursor                                                                            |
| Count                                | Applies to each cursor (`3w` moves every cursor three words). `2d3w` multiplies per cursor                                                                                                                                                                                       |
| Operator                             | Runs once, with one target per cursor (the range the motion or text object gave at that cursor). Overlapping targets are merged first. All edits go in one `pushEditOperations`                                                                                                  |
| Text object                          | At each cursor. A cursor where the object fails gets no target                                                                                                                                                                                                                   |
| Undo                                 | A command is **one undo step** across all its cursors. `u` puts back the cursor set the change started from (all N), in normal mode. `CTRL-R` puts back the cursors the change left (Monaco's undo stack keeps both; Vim puts them at the change's start)                        |
| Insert                               | Insert mode with N cursors types at every cursor. Monaco's own multi-cursor typing does this (`type` and IME commits apply at every selection)                                                                                                                                   |
| `.`                                  | Repeats the last change at **every current cursor**: a change made with one cursor and repeated with three applies three times. A count before `.` replaces the original count at each cursor                                                                                    |
| Registers                            | A yank or delete stores **one value per cursor**, in cursor order, with the type (`char` / `line` / `block`)                                                                                                                                                                     |
| Put                                  | When the register has as many values as there are cursors, each cursor gets its own value. Otherwise every cursor gets the whole register (all values joined as lines). This is VS Code's `multiCursorPaste: spread`                                                             |
| System clipboard                     | `"+y` with N cursors writes the values joined with `\n`. DevHub remembers the split for the text it wrote, so `"+p` (or Cmd+V) of that same text spreads again. Text from another app is one value; it is linewise if it ends in a line end (Vim's rule for a foreign clipboard) |
| Search `n` `N` `/…<CR>`              | Each cursor goes to its own next match                                                                                                                                                                                                                                           |
| `*` `#`                              | The pattern is the word under the **primary** cursor. Then each cursor goes to its next match                                                                                                                                                                                    |
| Marks                                | `m{a-z}` stores the primary. `` `a `` / `'a` go there with one cursor, as every jump does                                                                                                                                                                                        |
| Absolute jumps                       | Motions that are positions in the file (`G`, `gg`, `{N}%`, marks, `H M L`) collapse to one cursor, because they would merge anyway. Relative motions (`%`, `(`, `{`, `]]`) run per cursor                                                                                        |
| Jump list, change list               | Record the primary                                                                                                                                                                                                                                                               |
| Ex range                             | An implicit `.` range is **per cursor**: `:s/a/b/` with three cursors substitutes on each cursor's line, each line once. `'<,'>` from visual mode with N selections is the lines of each selection, as separate spans. An explicit range (`:%`, `:3,7`) is one span              |
| Macro                                | `@q` runs once with all cursors. It is not replayed once per cursor, since each command in it already acts on all of them                                                                                                                                                        |
| Scrolling, messages, the status line | Follow the primary                                                                                                                                                                                                                                                               |
| Visual mode                          | Each cursor has its own anchor, so there are N selections. `o` swaps the ends of each one                                                                                                                                                                                        |
| Visual-block mode                    | One rectangle per cursor (usually one). An operator on a block has one target per line of the rectangle. `I` / `A` / `c` on a block start insert mode with **one cursor per line**: in this design, block insert is simply multi-cursor insert                                   |
| After a block insert                 | `<Esc>` returns to normal mode **with the N cursors kept**, unlike Vim, which keeps one. A second `<Esc>` collapses them, as `<Esc>`'s order says (pending, then visual, then extra cursors)                                                                                     |

**Making cursors** (new keys; Vim has none of these):

| Keys                      | Does                                                                                                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gb`                      | Add a cursor at the next match of the word under the primary (in visual mode: of the selected text, as typed), as whole word. Repeat it to add more. vim-visual-multi's `<C-n>` and VS Code's Cmd+D |
| `gB`                      | Cursors at every match (VS Code's Cmd+Shift+L)                                                                                                                                                      |
| `<D-d>` / `<D-S-l>`       | The same as `gb` / `gB`, for VS Code habits, on the Mac. On Windows and Linux `<C-S-l>` is `gB`; VS Code's `<C-d>` is Vim's half page down there, so `gb` alone adds the next match                 |
| `<D-M-Down>` / `<D-M-Up>` | Add a cursor on the line below / above, at the same `wantX`, on the Mac; `<C-M-Down>` / `<C-M-Up>` on Windows, `<M-S-Down>` / `<M-S-Up>` on Linux (VS Code's: its desktops take Control-Alt)        |
| Alt+click                 | Add a cursor at the click (Monaco's `multiCursorModifier: "alt"`, reported to the engine)                                                                                                           |
| `<C-v>` … `I` `A` `c`     | Block to cursors (above)                                                                                                                                                                            |
| `<Esc>` in normal mode    | Back to the primary alone                                                                                                                                                                           |

## Undo, change grouping and `.`

- **Steps.** A normal-mode command is one
  step, a macro with its count (`5@q`) too. An ex line, including all of
  `:g` and `:normal`, is one step. An
  insert is closed at its start and at its end. Where it ends a step inside
  is one rule (`Engine.breakUndo`, `EngineCore.insert`), as in stock Neovim:
  - what the person types: at Monaco's typing stops (about a word or a
    line), before a `CTRL-W`, a `CTRL-U` or a paste, and at a cursor key;
  - keys that run as if typed (a macro, `:normal`, also under `:g`): before
    a `CTRL-W`, a `CTRL-U` or a paste alone, so the macro's or the line's
    one step ends there and another begins;
  - keys read without the person's bindings (`.`, a count's repetitions,
    `:normal!`, what a `keys` binding feeds): nowhere.
- `u` / `CTRL-R` / `:undo` / `:redo` take a count. `Cmd+Z` / `Shift+Cmd+Z`
  are `u` / `CTRL-R` outside insert mode, and Monaco's undo inside it.
  `u` puts the cursors back where the command, the macro or the ex line was
  typed, wherever its first edit was (`o` opens its line from the line's
  end, `:g` goes to its lines). After a visual change it is the selection's start (a
  block's top left), where `.` makes the change again.
- **How it is built** (`change.ts`, `run.ts`). Every command's edits are
  one batch, with an undo stop before it and after it; a command that
  starts insert mode leaves the step open, and `<Esc>` closes it, so `cw`
  and what is typed are one step.
  `ChangeContext.feedKeys(keys, { oneUndoStep })` keeps every change of the
  keys one step (`:normal`), `ChangeContext.oneUndoStep(f)` every feed in
  `f` (a macro's count). `EngineCore.stepFrom` keeps where a step was typed.
  `FakeView`'s typing makes no stops of its own, so in vitest an insert is
  one step; tests on it must not count on the typing stops either way
  (`page/typingStops.test.ts` has them, over Monaco's own editor).
- **`.`**. `repeat.ts` keeps the last repeatable `Command`, which is the
  resolved operator, motion or text object, count, register and char
  argument, plus the **insert log** if the command entered insert mode. The
  insert log is the keys typed in the insert, plus each IME commit as text
  and, for `".`, what a key put in that it does not say (`<C-r>a`: `.` reads
  the register again).
  `.` runs the command again at every current cursor and replays the log
  through the same insert primitives. After a visual operator, `.` acts on
  the same amount of text, measured from the cursor (Vim's rule; recorded as the `amount` target: the lines, and the
  graphemes, end column or block width in cells of the primary
  selection, and whether a block went to the line ends, `$`). A visual
  change that `.` repeats is therefore an operator bound in visual mode
  (block `I` `A` and visual `r` are, as Vim's OP_INSERT, OP_APPEND,
  OP_REPLACE); an action repeatable in visual mode is refused. The
  operator sees it as it saw the selection, a `visual` target (`d`'s
  linewise rule skips both, as Vim's).
  `"1p...` steps through the numbered registers.
- **Count on an insert** (`3ix<Esc>`, `3o…`): the log is replayed count−1
  times when the insert ends, in the same undo step as the typing.

## Registers

The set is Vim's, with what fills each: the head of `core/registers.ts`. A
register holds one value per cursor and a type (`RegisterValue`). `"+` and
`"*` are both the system clipboard; there is no `unnamedplus` by default
(Neovim's default).

`core/registers.ts` is the store. A feature reaches it as `ctx.registers`:
`yank`; `delete`, with the motion rule of `"1` as `numbered` (the motion's own
flag, `defineMotion({ numbered: true })`, on its target); `get`; `forPut` for
the spread; `setReadOnly` for `":`; and `toClipboard` for a write of
the system clipboard alone. `targetText` (`targets.ts`) gives a target's lines
as a value keeps them. A command with a register that is none (`"$`) fails, as
Vim beeps.

The clipboard goes through a `ClipboardPort` given to the engine; the page
implements it with the bridge's `writeClipboard` / `readClipboard` (main holds
the clipboard, [clipboard.md](clipboard.md)). The engine reads it while it
handles a key, so the port's `read` is synchronous: the page keeps a copy, read
when the page gets the focus and after every write.

**GUI clipboard keys**: `Cmd+C` copies the selection in
visual mode and stays in visual mode; in normal mode it copies the line.
`Cmd+X` cuts (copies, then deletes into `"_`). `Cmd+V` pastes as one undo
step in every mode. These are GUI operations next to Vim's registers, and
they do not change `""`: the copy writes the clipboard alone
(`Registers.toClipboard`), one value per cursor, which `Cmd+V` spreads
again. In insert mode `Cmd+S`, `Cmd+F`, `Cmd+A`, `Cmd+C` and `Cmd+X` are
`CTRL-O` and the key (`InsertContext.oneNormalCommand(then)`): one
normal-mode command, then back to the insert.

## Search

- Patterns are **JavaScript regular expressions**. `\n` matches across lines.
- A pattern ends at its delimiter as Neovim's does (`LineReader.pattern`,
  `model/lineHead.ts`, for `/`, `?`, a range, `:s`, `:g` and `:sort`): not
  inside `[…]`, and `\` and the delimiter mean what they mean in Neovim's
  patterns, an operator (`:s+a\+b+x+`: one `a` or more) or the character
  itself (`:s.a\.b.x.`; `_` `@` `%` `&` too, which begin operators there that
  this language has not, and `?` in `:sort`). The person is shown it as typed; `"/` holds it as
  this pattern language writes it, so that it can be put in a line again.
- 'ignorecase' / 'smartcase' work. The letters inside an escape such as
  `\W` do not count as uppercase. 'smartcase' is not used for `*` `#` `gd`
  `gD` (and visual `*` `#`), nor for `n` `N` after them until the next `/`
  (`LastSearch.noSmartcase`, `searchMatchCase`), as Vim.
- The read-only `"/` is the last search's pattern (the register store reads
  `lastSearch`). `n` and `N` after `:noh` or `CTRL-L` draw 'hlsearch' again.
- 'wrapscan', 'hlsearch', 'incsearch'. Offsets work (`/foo/e+1`). One wanted
  difference from Neovim: after a search with a line offset (`/pat/-1`,
  `?pat?+1`, `/pat/+0`), `n` and `N` go on to another match. Neovim's may
  stay where it is, as the next match from there is the same one.
- While a search is on (a last search that `:noh` or `CTRL-L` has not
  switched off), the status bar's right side counts it: the match the
  cursor is at among all of them, `12/24` (the last match at or before the
  cursor; 0 before the first), as the search line counts at its end while
  it is typed (`activeSearchCount`; the file tree's search is counted the
  same way in its window). A search that goes round the end of the file
  says nothing else: the count is where it says where the match is.
- `E383` for an invalid pattern. It is the last search all the same, as
  Vim's (`takePattern`, `core/search.ts`): `n` says so again.

The search is the engine's own
(`core/search.ts`, run over the `TextBuffer`), because there is no find
widget to agree with. Monaco only draws: 'hlsearch' and 'incsearch' are
decorations from `WindowView.setHighlights`. 'hlsearch' is drawn by a hook
on `inputDone` (after every key, commit, command line or click the engine
handled), when the buffer's version, the pattern, its case or the switch
changed, or the rows on screen are no longer among those drawn. It draws
the matches on the lines on screen and one window's height above and below
(`shownLines`), as VS Code's find draws what the view shows, and a scroll
that leaves them draws again (`followScroll`, from the page's scroll
event); 'incsearch''s other matches and 'inccommand''s `:s` preview are
drawn the same way. A pattern that cannot match a line break (by its
spelling, on the safe side: `mayCrossLines`) is searched a line at a time
from the cursor, with the same matches as over the whole text; one that may
is searched over the buffer's text joined, once per version. Monaco's find
widget is never created ([Keys](#keys-what-reaches-monaco)).

## Marks, jumps, macros

- **Marks**: `m{a-zA-Z}`, `` ` `` and `'`, and the special marks
  `` ` ' [ ] < > . ^ ``. A command that
  leaves its text where it is (a yank, `>`, `gU`, `gq`, visual `r`) says
  what it was given, and `[` `]` are its ends, whatever of it changed
  (`ChangeContext.markChanged`); any other sets them to where its edits
  are. Of whole lines they are the first line's first character and the last
  one's last, of every command (Neovim's column there is another by the
  command). After an insert `[` is where it began (`o`: the line opened) and
  `]` just after what was typed. `.` is the change list's newest (`changedAt`): where
  the first line a command changed starts (a line it was given and left as
  it was, an empty one say, is not one, where Neovim's `.` goes to the first
  line given), and the last character typed. Marks follow edits (`mapThroughEdits`). A deleted line takes its
  marks with it. Uppercase marks are file marks across buffers, as in Vim:
  a motion may answer a position in another buffer (`MotionResult.buffer`), and the
  executor records the jump and has the window show that buffer through the
  session (`jumpToBuffer`), only for a plain jump (after an operator or in
  visual mode `` `A `` is E20, as Vim's `getmark(changefile)`). `'A` into
  another buffer lands on column 1 of the mark's line (its text is not the
  engine's). `CTRL-O` / `CTRL-I` stay actions: Vim's are "not a motion
  command" (`d<C-o>`, `v<C-o>` do nothing there).
- **Jump list and change list are Vim's own.** Each window has a jump list
  (`CTRL-O` / `CTRL-I` / `<Tab>`, `:jumps`), and each buffer has a change list
  (`g;` / `g,`, `:changes`). DevHub's `Cmd+Q ,` / `.` (Back / Forward across
  DevHub) stay main's and do not touch either list.
  `:e {file}` and `:b N` of another buffer are jumps, and so is every open
  from outside a command (a picker's, the file tree's, the result list's
  `<CR>`): the controller's `markJump` records it in the window the file
  opens in, at that window's cursor, so `CTRL-O` there comes back.
  `openPath`'s `at` in a window that already shows the file is the
  `placeCursor` effect, which the page applies to the engine that goes on
  (it reads `cursorsByBuffer` only when it is made).
- **Macros record keys, not commands**: the keymap is DevHub's, so a key is
  the true unit. `q{reg}` stores the keys typed (each IME commit is stored as its text) in
  the register as charwise text in Vim notation. So `"ap` pastes a macro,
  editing it and `"ay` back works, and `@a` of yanked text runs it, all as in
  Vim. `@{reg}`, `@@`, `@:`, `Q` (Neovim: the last recorded register),
  counts, and visual `@{reg}` (runs once on each line) all work. A macro
  stops at the first command that fails at every cursor.

## Buffers, windows, tab pages

`editor/session/` is a pure model of the whole editor of one Workspace
(`model.ts` holds the shapes):

```ts
interface Session {
  readonly root: string; // the Workspace's folder (`:ls` names)
  readonly buffers: ReadonlyMap<BufferId, BufferEntry>; // numbered from 1, never reused
  readonly windows: ReadonlyMap<WindowId, Win>; // each the subject of one place of the layout tree
  readonly current?: WindowId; // the window of the tree's focused place; none while no window is
  readonly next: { buffer; window }; // never lowered, not even by `:qa`
}
interface BufferEntry {
  number;
  kind: "file" | "untitled" | "page" | "list" | "preview";
  path?: string;
  listed: boolean;
  loaded: boolean;
  text?: { modified: boolean }; // the page's `Loaded`: whether it is modified is asked of it, never kept
  readOnly?: boolean;
  conflict?: Conflict;
  lastCursor?: Pos;
  list?: { title; text; from?: WindowId }; // kind "list" alone
}
interface Win {
  id;
  buffer: BufferId;
  alternate?: BufferId;
  cursorsByBuffer: ReadonlyMap<BufferId, CursorPlaces>;
}
```

A `list` buffer (a result list, `addList`) is a buffer of no file whose
text is made with it: it is named by its `title` (`Grep: foo`, not `[No
Name]`), always `readOnly`, never modified, and remembers the window it was
sent from (`<CR>` on a line shows its match in the Editor window last
used, as Vim's quickfix: `openOutside`). Its title, text and window are in
the session, so `:restart` and a hot exit give it back as it was made; the
page makes its model with that text at `loadBuffer`. `openPath` never reuses
it (only an empty untitled buffer).

A buffer with `readOnly` (a file that could not be read, a result list)
is not modifiable, as Vim's 'nomodifiable': every edit of a command, insert
mode, `u`, `CTRL-R` and `:r` are refused with
`E21: 読み取り専用のため変更できません` (`ChangeContext.modifiable`; `run.ts` drops the
command's edits before they are applied), while motions, yanks and search
work; `:w` of it is `E45` without `!`.

**Where the windows are is the tree's** (`docs/decisions/layout.md`). A window is the subject of a place of the Workspace's
layout tree, as a terminal pane is: where it is, its size, which tab it is
in and which place has the keyboard are the tree's, drawn by the tree (its
tab strip, its titles, its sashes), and changed by the one `pane` command
set every kind of pane shares (`model/paneCommands.ts`; `devhub pane`,
`<D-q>w`, the pointer). The session keeps what is the Editor's: the
buffers, each window's buffer, alternate and cursors, and which window is
current, as the tree last said. There is no layout in the session, no tab
page and no `'showtabline'`.

Each operation is a function `(session, args) → Step`, and
`Step = { session, effects, error?, beep?, message? }`: an error fails the
command with its message, a beep fails it without one. Effects are what
the page carries out and cannot see by comparing two sessions:
`loadBuffer` (make the text model), `unloadBuffer` (with `discard` when
changes are dropped), `wipeBuffer`, `openWindow` (with the window it was
made from, whose view state the new editor copies), `closeWindow`, and
`pane`: a pane command's words for the tree (`session/model.ts` `pane`,
`paneOf(window)` naming a window's place `editor:N`). A step sends at
most one. The window commands are those words: `:sp` is `pane split up
--of editor:N --kind editor --buffer B --focus`, `CTRL-W l` is `pane go
right`, `:q` is `pane close editor:N` (the table in
[Window commands are pane commands](#window-commands-are-pane-commands)).
The tree answers through the Editor's port (`main/pane/editorPages.ts`,
`main/editorHost/panes.ts`): it asks the page for a window when it makes
an `editor` place (`openWindow`, the subject it names) and tells it which
windows' places ended (`closeWindows`), and its reading (the app's
snapshot, `shell/window/editorTree.ts`) says which place is focused, which
the page makes current. A window the tree does not know and a place whose
window the page does not have are reconciled level-triggered, as PTYs are:
the page says its windows (`tellEditorWindows`) and the tree agrees with
them.

**Keys wait for the tree.** A pane command is a round trip, but what was
typed after it lands where it would have synchronously: while a pane
command sent from the Editor is unsettled, the engine holds the keys (the
one queue that already serialises them: `suspendForResult`, the same wait
a language server's answer uses), and the rest of an ex line waits too
(`:vs | e a`); they go on once the tree's reading that carries the result
has come, or are dropped with the refusal's error. That reading is the one
the page asks for after the answer (`getSnapshot`): a snapshot main sent
is not ordered before an invoke's answer, so the one it sent may come
later (seen after a page reload, a macro's `dd` landing in the window it
left). `:vs<CR>ifoo`,
a macro's move to another window then `dd`, and `:normal`, act on the window
that results. There is no timeout that drops or reorders a key; a command
that never settles says so in the status bar, as any wait does.

An engine is bound to one `TextBuffer`, so a window whose buffer changed
gets a new engine, and so do the windows of a buffer that is unloaded and
loaded again in one step (the `[無名]` reuse below: a new text model
under the same number). A window is drawn at its place's slot
(`shell/window/slots.ts`, the one mechanism the browser's pages use too):
its frame, its editor over its own status line, moved into the slot the
tree's region lays at the place's rectangle; a window whose place is not
on screen is held out of sight, its editor still running.

A change made in one window carries the cursors of the others on its
buffer through it (`EditorHub.changed`): they stay on their text, and their
windows do not scroll to them.

The page notes each window's cursors (`noteCursors`) after each command;
they are where the window comes back to in a buffer (`cursorsFor`) and the
`line N` of `:ls`. A window's jump list is `core/jumps.ts`'s, kept by
window id, not a field of `Win`.

**The session port.** A command reaches the session through
`ChangeContext.session` (`SessionPort`: `state`, `window`, the session's
current one, and `apply(step)`). The page gives each engine a
`SessionHost` (`createEngine({ session })`; `session/host.ts`, whose
`SessionStore` keeps the state and hands the effects on), and `apply`
fails the command on a step's error or beep. So `CTRL-W`, `gt`, `CTRL-^`,
`:sp`, `:b` and the pickers are ordinary registry entries. Whether a
buffer is modified is asked of its text (`isModified`; the page gives the
session each loaded buffer's `Loaded`), never kept in the session: so
`:s/a/b/ | x` writes and `… | qa` stops. Without a
session, reaching it throws (a bug, as `"+` without a clipboard is). The
test harness takes one too (`vim(…, { session })`). Keys fed after a step
that changes the current window (a macro's window move then `dd`, `:normal`)
and the rest of an ex line after one (`:sp | s/a/b/`, `:b 2 | %s/x/y/`) go
on in the new current window's engine (`createEngine({ elsewhere })`,
asked between whole commands), fed there as they were where they started
(`continueFrom`: a macro's `:s///c` cannot ask there either). They go on once the tree has answered
(above), so a split's window has its engine; the editors and models a step
leaves are disposed only once the outermost command is done. A window whose file is still being read takes
none of them: the rest fails, with a message, rather than run on a text
the read is about to replace. The page otherwise carries out a step's
effects once the engine call that applied it returns (`page/controller.ts`).
Writes are such effects, and they land later (main answers), so a command
after a write in the same line (`:wq`, `:x`, `ZZ`, `:wqa`, `:xa`, `:w | q`,
`:w copy | q!`, `:w | bd`, `:w | e!`) cannot read the buffer as saved. The
rule: a buffer with a write of its text queued or in flight, to its own file
or another, has `writing` set in the live session; what lets go of the text
(`closeWindow`, `quitAll`, `deleteBuffers`) or takes the file's over it
(`reloadOwnFile`) then does not run but returns the effect `afterWrites`,
sequenced after the writes. The page waits for the buffer's writes in flight
(`:qa`: every buffer's), and only if all of them landed is the command given
again on the session as it is then (`session/afterWrites.ts`). What was typed
while the write was under way is not in it, so the command asks about it, the
one question with 保存して… / 破棄して…: the `!` of `:wq!` and `:wqa!` is
the write's, not the close's (but for `:wq! {file}`, whose buffer keeps its
own changes). A write that fails (changed meanwhile, the
disk refusing, a file already there) has said so in a notice, and the
command does not happen: nothing closes, no change is dropped, `!` or not. A
write typed earlier that is still in
flight makes a later `:qa` wait the same way. All
the engines of one page share one register, option and state store
(`createEngine({ shared })`): engine-scope state (file marks, the last
search, the registers) is the editor's, buffer-scope state is per buffer.
An engine lives while its window does. The engines also share an `EditorHub` (`services.ts`):
`.`'s last change, what the last insert typed (`".`) and the macro being
recorded are the editor's (`EngineShared`), as Vim has one of each, so `.`
in one window repeats a change made in another and a recording goes on
across a window change. A buffer change is heard by the `bufferChange`
hooks once, however many windows show the buffer (every `MonacoBuffer`
over one model hands its listeners the same `ContentChange`), in the
engine whose command made it; one no command made (an IME commit Monaco
typed, a reload) goes to the current window's engine when it shows the
buffer, else to the first engine told. So marks, the jump list and the
change list follow an edit once.

**Vim's commands on them:**

- **`:q` closes the window's place, not the buffer.** The buffer becomes
  hidden: Neovim's default 'hidden' applies, so nothing is lost. Every
  close goes through the tree's one close rule (`pane close`): a place
  whose subject would lose something refuses, and nothing of a multi-close
  closes (all or none). The Editor's refusal is its last window on a
  modified buffer (`model/editorSession.ts` `closeLoses`): then the
  changes would be out of reach. The Editor checks its own `:q`, `:clo`,
  `CTRL-W q c` and `:qa` by that rule before it sends them, as Vim checks
  `:q` (`session/windows.ts` `closing`): `E37`, said as the
  unsaved question, 保存して閉じる / 破棄して閉じる
  ([Feedback](#feedback-what-a-modern-editor-says-and-where)); `!`
  (`--force`) closes it anyway and unloads the buffer, its changes
  dropped. A close the tree refuses (`:on` past a terminal that runs a
  command, the pointer on a place's close button) is the person's own
  close, from the `:` line and from a key alike: the tree's own question
  (close anyway / cancel), which says what would be lost. `:wq` `:x` `ZZ` write first, then
  close it. Closing the last window leaves the buffers: the Editor has no
  window until the person shows it again (a new place, on a new empty
  buffer). The keys go to the place the tree focuses next.
- **`:qa` is "close this set of places"**: every place of the Editor's kind
  in the Workspace (`pane close editor:N --scope kind`), the same close
  `:tabclose` (`--scope tab`) sends,
  all or none; `:qa!` forces it. A modified buffer only those windows show
  stops it (`E37`, the unsaved question). It never closes the
  Workspace, which still has its terminal and Agents.
  Restarting the Editor itself (the page, and later its language servers)
  is `:restart`, which keeps the session and its unsaved buffers
  ([Hot exit](#hot-exit)).
- **Buffer numbers** are given when a buffer is first seen and are never
  reused. Opening the same path again gives the same buffer: a file has one
  buffer, always, and whatever would make a second one is refused before the
  disk is touched. `:sav` and `:w {file}` name `E139` (asked again when the
  file is written: it may have been opened meanwhile), and nothing is renamed
  or moved onto the path of a buffer with unsaved text, by the tree or by a
  workspace edit (`session/buffers.ts` `unsavedAt`: save or close that buffer
  first). A buffer with nothing unsaved gives way: what moved to its path
  takes its windows. Two paths of one file (a symbolic link; another case, on
  this Mac's disk) are one buffer too, as in Neovim, once the second is read:
  the read answers with the file's own path (`EditorFileReadWire` `real`), the
  windows that opened the second show the buffer already there (`joinBuffer`),
  and the second path means it until it is unloaded. The first
  file opened in a window on an empty, unmodified `[無名]` buffer that
  no other window shows takes that buffer and its number, as Vim's
  buflist_new does, so no `[無名]` is left behind.
- **`:bd`** closes no place: every window that shows the buffer shows
  another, its alternate buffer if it is listed, else the next listed
  one, else the one before, else a new empty buffer. This is a deliberate
  difference from Neovim, which closes those windows (`:help :bdelete`):
  a window is a place of the Workspace's tree, and where places are is
  the tree's, changed by pane commands only. It is one rule for every
  buffer: a file's, the LSP trace's, a result list's, a `--help` pane's. `:bd` unlists and unloads and keeps the number and
  last cursor; `:bw` forgets the buffer.
- `:ls[!] [flags]` uses the flags `u % # a h - +`. `:b {N|name}` matches names Vim's way (`E93` / `E94`). `:bn` `:bp`
  `:bf` `:bl` `]b` `[b` `]B` `[B` `CTRL-^` `:bd[!]` `:bw[!]` all work
  (`E89`). Each window has its own alternate buffer, and a split starts with
  the alternate of the window it was split from. The listing is an output
  buffer ([Command output](#command-output)).
- **`CTRL-W` and the window and tab commands are pane commands**, for
  editor windows and every other place alike
  ([Window commands are pane commands](#window-commands-are-pane-commands)).
  In insert mode `CTRL-W` deletes a word.

Every buffer keeps its `ITextModel` while it is loaded, whichever tab its
windows are in.

**Persistence.** The session (its windows, the buffer list with paths,
numbers and last cursors) is kept per Workspace by main (`editorHost`, in
`editor-sessions.json`, [state-files.md](state-files.md)). It is saved a
second after it changes and restored when the page loads. Where its windows are is the tree's,
kept with the Workspace's layout; a window the tree has no place for when
the page says its windows leaves the session, as a PTY with no place does. Registers, the search lines'
history and marks are in the memory of each Workspace's Editor and go with
its page; the `:` lines' history is one for the window and main's
([keybindings.md](keybindings.md), "Where it is typed"). The
editing state itself lives in the renderer, so no keystroke waits for a round
trip. CONTRIBUTING's "frontend code consumes immutable snapshots" has a
stated exception here: main owns files, persistence and the external-change
policy's inputs, and the page owns the editing state.

### Window commands are pane commands

Each of Vim's `CTRL-W` commands and `:` window commands is the one pane
command it names (`core/actions/windows.ts`, `core/ex/commands/windows.ts`,
`core/ex/commands/tabs.ts`), sent about the current window's place. `!` is
`--force`. The `CTRL-W` commands are actions a binding can name
(`action:windowLeft`) and have no key by default: panes are moved between
with the prefix, and `<C-w>` in normal mode is free.

| Editor                                                       | Pane command                                           |
| ------------------------------------------------------------ | ------------------------------------------------------ |
| `CTRL-W w` `W` `t` `b` `p`                                   | `pane focus next` / `prev` / `first` / `last` / `back` |
| `CTRL-W h` `j` `k` `l`                                       | `pane go left` / `down` / `up` / `right`               |
| `CTRL-W H` `J` `K` `L`                                       | `pane move editor:N left` / `down` / `up` / `right`    |
| `CTRL-W T`                                                   | `pane move editor:N new-tab`                           |
| `CTRL-W x`                                                   | `pane swap`                                            |
| `CTRL-W r` `R`                                               | `pane rotate`, `pane rotate --reverse`                 |
| `CTRL-W =`                                                   | `pane equalize`                                        |
| `CTRL-W +` `-` `<` `>` `_` `\|`                              | `pane resize`                                          |
| `CTRL-W s` `v` `n`, `:sp` `:vs` `:new` `:vne`                | `pane split … --kind editor --buffer B --focus`        |
| `CTRL-W c` `q`, `:q` `:clo`                                  | `pane close editor:N`                                  |
| `:qa` `:quitall` `:wqa` `:xa`                                | `pane close editor:N --scope kind`                     |
| `:tabnew` `:tabe`                                            | `pane tab new --kind editor --buffer B --focus`        |
| `:tabc`                                                      | `pane close editor:N --scope tab`                      |
| `:tabn` `:tabp` `:tabN` `:tabfir` `:tabr` `:tabl`, `gt` `gT` | `pane tab N` / `next` / `prev`                         |
| `:tabm`                                                      | `pane tab move N`                                      |
| `:tabs`                                                      | the tree's tabs, listed by the Editor                  |

Windows are panes, so they share a row or a column evenly whenever one opens
or closes, as with Vim's 'equalalways' (`docs/decisions/layout.md`, "A row is
evened as panes come and go"); `:10split` takes its size from the window it is
beside, and `pane fix` is 'winfixwidth' and 'winfixheight'. There is no option
to turn it off.

Not there: `{N}CTRL-W w` (the places are not numbered) and `:{N}tabnew`'s
position (the tree adds a tab at the end).

## The file tree

The Workspace's file tree is a page like any other: a row of the one
new-page picker (`<D-q>c` in a new tab, `<D-q>v` right, `<D-q>s` below;
`pane split left --choose` on the command line), labelled ファイルツリー
(`new:editor:files` from the CLI's `pane answer`), and placed, split,
moved, resized, fixed, closed (`<D-q>x`, its own `q`) and kept across a
restart as any pane is (`docs/window-and-pages.md`). No key of its own
shows or hides it and it has no place of its own: it lands where the
picker was asked for, and takes its room as any new pane does. Several
panes may show it at once: one tree, its root (the Workspace's folder),
folders and cursor kept once, drawn in each. It is drawn by the Workspace's Editor (a
window on the session's `files` buffer, `session/ownBuffers.ts`,
`page/fileTree/`), so its keys are nvim-tree's (`page/fileTree/model.ts`;
those that move and fold, with their counts, are every list's,
`page/rowKeys.ts`; `<C-d>` and `<C-u>` move half a page and scroll the view
with the cursor, as in a window; `/` and `?` search as a window does: the one command
line, the pattern matched against each row's name with the Editor's case
options, the cursor on the row it finds as it is typed, `<CR>` staying
there and `<Esc>` going back, then `n` `N` to the next and previous row it
finds; nothing is hidden) and `q` closes its pane. A file chosen opens as nvim-tree's
`api.node.open` does (`OpenWay`, `page/openOutside.ts`), its
keys a common nvim-tree setup's (nvim-tree's defaults, as an `on_attach` keeps them, and
`l`; `splitright` and `splitbelow` set the sides):

| Key                       | Opens the file                                       |
| ------------------------- | ---------------------------------------------------- |
| `<CR>`, `o`, `l`, a click | in the Editor window last used, which then shows it  |
| `<C-v>`                   | in a new window right of the Editor window last used |
| `<C-x>`                   | in a new window below the Editor window last used    |

On a folder `<C-v>` and `<C-x>` open or close it, as `<CR>`. The Editor
window last used is the one that had the keyboard last and shows a file
or an untitled buffer: back past the tree, a result list, a preview and
any pane that is not an Editor window (a browser, a terminal), within
the tab on screen (`EditorController.textWindow`); there the window
switches the buffer it shows, as `:e` does, and the file it showed stays
its alternate. That is the Editor page's own doing, not a page put in
its place (`docs/decisions/layout.md`, "A pane's page is never
replaced"). With no Editor window in the tab, the file opens in a new
window right of the tree. The window the file opens in has the keys
after; a click leaves them to the tree, a double click gives them to the
window.

Shown again, the tree is as it was left: its folders open or closed, its
cursor, and scrolled where it was (`page/fileTree/tree.ts`, "What it
shows, kept": the state is the Workspace's Editor page's, which outlives
the tree's window; it lasts as long as the page, not across a restart,
as the windows' scroll does). One rule changes that: shown while the
Editor window last used shows a file under the tree's root, the tree
opens the folders down to that file and puts the cursor on it, brought
into sight (nvim-tree's `find_file`). With no such file (an untitled
buffer, no Editor window, a file outside the root or in a container)
nothing moves. The cursor's row is brought into sight whenever the cursor
moves, and only then: a folder listed again (each showing lists the shown
ones again, as nothing follows them while the tree is away) leaves the
scroll where it is.

### Files: what the tree does with them

The tree is a file manager as Finder and VS Code's Explorer are. Its file
operations are commands of the one binding table (`docs/keybindings.md`),
`files:<id>` in the `files` place (the tree with the keys), looked up
before its list keys above; the same commands are the right-click menu's
items, so a key and an item are one command (`model/fileTreeCommands.ts`,
`page/fileTree/treeFiles.ts`). Each acts on the cursor's row (a right-click
puts the cursor there first; below the rows, on the root). The tree has
one cursor and no selection of several rows, so each acts on one row.
They are commands of the one command line too: `:` in the tree's window
opens the Editor's line over it, which names each (`files:copy`) with its
keys and runs it on the cursor's row as its key would; on a line opened
anywhere else each is a disabled item saying why, and refused so
(`page/lineCompletion.ts` `editorCommands`, `whoRuns`).

| Command                  | Keys (defaults)                                     | Does                                                                            |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `files:newFile`          | `a`                                                 | 新しいファイル in the row's folder (a trailing `/` makes a folder)              |
| `files:newFolder`        | `A`                                                 | 新しいフォルダ there                                                            |
| `files:cut`              | `x`, `<D-x>` (Mac)                                  | 切り取り: kept for a paste (the row drawn dragged until then)                   |
| `files:copy`             | `c`, `<D-c>` (Mac)                                  | コピー: kept for a paste                                                        |
| `files:paste`            | `p`, `<D-v>` (Mac)                                  | 貼り付け into the row's folder: what was cut is moved (once), copied            |
| `files:duplicate`        | `<D-d>` (Mac)                                       | 複製 beside it (`a copy.txt`)                                                   |
| `files:rename`           | `r`, `<F2>`                                         | 名前を変更                                                                      |
| `files:trash`            | `d`, `<D-BS>` (Mac), `<Del>` (Windows, Linux)       | ゴミ箱に入れる, after a question whose first row (Return) is the trash          |
| `files:copyPath`         | `gy`                                                | パスをコピー (absolute)                                                         |
| `files:copyRelativePath` | `Y`                                                 | 相対パスをコピー (from the tree's root)                                         |
| `files:revealInFinder`   |                                                     | Finder で表示, ファイルマネージャーで表示 off a Mac (this Mac's Workspace only) |
| `files:openInTerminal`   |                                                     | ターミナルで開く: a terminal tab of the Workspace in the row's folder           |
| `files:setRoot`          | `;`, `+`, `<D-CR>` (Mac), `<C-CR>` (Windows, Linux) | ルートにする: the row's folder becomes the tree's root                          |

The Mac's chords are Finder's and VS Code's Explorer's. On Windows and
Linux Delete trashes, as Explorer's does; Control's letters stay the
tree's (`<C-v>` `<C-x>` open in a split, `<C-c>` cancels), so cut, copy,
paste and duplicate are `x` `c` `p` and the menu there.

Return is not rename, as it is in Finder: in the tree it opens (the table
above, nvim-tree's), so rename is nvim-tree's `r`
and VS Code's `<F2>`. A row's folder is a folder row itself, a file row's
folder, and the root below the rows. A row dragged is moved, copied with
the platform's copy modifier (Option on the Mac, Control on Windows and
Linux), onto the folder that wears the drop mark; a folder
the row cannot go into (itself, under itself) wears none and takes no
drop. Files dragged from the OS are copied in.

The menu (DevHub's native context menu, `showContextMenu`) lists the
commands in groups, each greyed where it cannot act (nothing to cut on the
root, no paste with nothing kept) and with its first single key from the
table in effect, then the enabled extensions' `command.fileTree` entries
whose `when` holds for the row (`docs/extensions.md`, "File tree
entries").

Every operation runs in main, never in the page, as one
`EditorTreeOpWire` (`main/editorHost/files.ts` `treeOp`), and is one
command on the Workspace's machine (`main/editorHost/treeActs.ts`), so one
round trip over SSH, whatever number of paths it is on. It is the same
script on every machine, this one included; all that can refuse it is
looked at in that command, next to the act, and its paths are its
arguments, never read by a shell. A workspace edit's create, rename and
delete are the same acts:

- **Confined to the tree's root.** Each path is resolved there (the
  `realpath` of its folder: a symbolic link that points out of the root
  takes no operation with it; a link row itself is moved or trashed as
  the link) and refused unless it is under the root's resolved path. The
  root is never renamed, moved or trashed. A path with `..` is refused.
- **Never over anything.** A move or a copy into a folder that has the
  name lands under the next free one, Finder's and VS Code's (`a.txt` →
  `a copy.txt` → `a copy 2.txt`). A rename to a taken name is refused; one
  that changes only the case of the name (`Foo.ts` to `foo.ts`) is done on a
  disk that ignores case, where the new name is the file's own. A
  name that is taken between the look and the act is not written over
  either (no-clobber, `mv -n`); a copied file is made whole beside its place
  first (`.devhub-copy-*`), so its place gets all of it or nothing.
- **Never deleted for good.** Trash is the Trash (`shell.trashItem`). A
  Workspace on another machine has no Trash: the trash is refused, and
  said, and nothing is deleted.
- **Said.** What an operation could not do is a notice, each path with
  why, in Japanese. A connection lost meanwhile does not stop an act that
  began: the notice says that it is done, or under way, or never began, and
  the tree, listed again, shows which. After an act, the folders it touched are listed again and
  the row it made or moved is revealed and the cursor's; buffers of what
  moved follow it. There is no undo.

## The chrome: status lines, command input, messages

DevHub draws all of these, none of them a Monaco widget, and draws them as
VS Code draws its chrome: DevHub's UI font, laid out as UI.
Monospace is only for buffer text, quoted buffer text (a register's
contents, a line in `:marks`) and terminal output (`:!`). The layout is
`page/frames.ts`; the components are `page/Chrome.tsx` and its neighbours.

- **The tab strip, the titles, the sashes** are the tree's, as for every
  pane (`docs/decisions/layout.md`): a place's title and its tab's label
  are its window's buffer name (`page/frames.ts` `paneLabel`), told to
  the tree with the windows.
- **The status line** (`StatusBar`): one for each window, along its
  frame's foot; the current window's is the whole bar, on the chrome's ground, its items the design
  language's status item (`docs/design-language.md`, "Status bar"): an
  icon and a word or a count, a state shown by its icon and tone, never a
  sentence. On the left the mode (`ノーマル`, `挿入`, `ビジュアル 行` …),
  `記録中 @q` while a macro is recorded, the buffer name with `変更あり`,
  `読み取り専用`, `マージが衝突`, what stands about its file (`競合`, `削除済み`, `保存失敗`,
  in the warning role: a press brings its answers up over the text), the diagnostics (each
  severity's icon and count); on the right
  the number of cursors when there is more than one (`カーソル 3 個`),
  `4 行、2 列`, the indent (`スペース: 2` / `タブ幅: 4`), the file's
  encoding (`UTF-8`, `Shift_JIS`, …: [Encodings](#encodings)), `LF` / `CRLF`, the language, and its language servers:
  one item a server (its name and its state's icon: serving, at work,
  off, warning, error), or one item `言語サーバー N` with the worst
  state's icon when there are more than two. Their reasons, capabilities
  and a part's word are the tooltip's and `:lsp info`'s, never the
  bar's. What is not a text a person writes says what is true of it and no
  more (`page/frames.ts`, `SAYS`): a result list or a command's output its
  mode and its line of how many (`3/40`); the file tree, the Markdown
  preview and the LSP trace, which are drawn over their editor and have no
  modes, their name first, and the tree its row of how many and its search.
- **There is no message line.** DevHub tells the person something in one
  way, its notices. What a command says in one line is sorted
  (`page/messages.ts`, "What a command says" below): a confirmation of
  what the person just did and can see is not said at all; an answer the
  person asked for, or a result the screen does not show, is an info
  notice; an error goes where `feedback.ts` puts it.
- **The command line** (`CommandLine.tsx`): there only while `:`, `/` or
  `?` is being typed, at the top of the window where every command line
  is (`lineLayer.ts`). It is the one command line (`docs/keybindings.md`
  "Where it is typed": one component, one place, one table, one completion
  menu, one history; `<D-q>:` in the Editor is `:`): one line of the
  Editor's own component in insert mode, the lines of its kind typed
  before above it.
  `:` in visual mode starts with `'<,'>` and leaves the cursor at the
  selection's start, run or not, as Vim's; `{count}:` starts with
  `.,.+{count-1}`; `d/foo<CR>` keeps the operator. 'inccommand' and
  'incsearch' previews are view decorations, and a search line says what
  it finds at its end.
- **A question** (`:s///c`, `ChangeContext.ask`): a command asks for one
  key, and a notification at the bottom right of the windows shows what it
  asks (UI font, the quoted replacement monospace) with each answer as a
  keybinding label and what it does, as VS Code shows one
  (`page/Question.tsx`); the match is highlighted. Every key goes to the
  asking engine until one of the answers is typed (others are dropped), and
  no other window takes the focus: nor does the file tree (a key and a
  click into it give it nothing while a question or a shell command waits,
  `EditorController.waitsForKey`), and a picker does not open. The command and all its answers are one
  undo step. A command that asks ends its line: more commands after it on
  the line, or a command running it (`:g`, `:normal`, fed keys, `.`), is an
  error and nothing is asked.
- **Errors.** The Editor draws no error line of its own: an error goes where
  a modern editor says it
  ([Feedback](#feedback-what-a-modern-editor-says-and-where)) — nowhere
  when the key simply cannot do anything, under the command line or at
  the cursor when it is a reply to what was typed, or DevHub's notice
  (`notices.ts`, `EditorPagePorts.report`) when it is a failure or a state
  the person must know.
- **Command output** of more than one line is not the status bar's: it is
  a buffer ([Command output](#command-output)).

## Command output

What a command says in more than one line — `:ls` / `:files` /
`:buffers`, `:tabs`, `:reg` / `:di`, `:marks`, `:jumps`, `:changes`, a
`:set` listing, `:set --help`, `:!cmd` (and `:w !`, a failed filter),
`:lsp info`, an extension's info and log — is a read-only buffer of no
file, Neovim's scratch (`nofile`) buffer, in a window below the current
one, at most 'previewheight' (12) lines high (`session/output.ts`). A
command says it with `ctx.output(text, title)` (`ExContext`); the page
takes it from the `EngineMessage` (`messages.ts` `takeOutput`). It is a `list`
buffer named by its command, so every motion, search, yank, window command
and `:q` / `:bd` work on it as on any buffer, and the one binding table
applies: it has no keys of its own. Running the command again replaces the
text of the buffer it made, in the window that shows it (one buffer per
command); `:lsp info`'s is kept up to date while it is open. One line is
not output: it is an info notice.

**The focus never moves to a command's output.** Running a command whose
output opens or updates its buffer leaves the focus, the cursor and the
mode exactly where they were, in every case: the first run, a run again,
from the Editor's `:` and from `Cmd+Q :` elsewhere. The person goes into
the output with the window commands (`CTRL-W j`, a click) and closes it
with `:q` or the window commands (`:bd` leaves its place, showing another
buffer). There is no exception per
command and no setting for it.

The command line elsewhere (`Cmd+Q :`,
`shell/window/DocumentCommandLine.tsx`) has no
window of its own to split: a refusal is the note under the line it
opens again, where it was typed, and `--help`'s usage is an info notice
(its summary the command, its detail the usage). A command it runs that
writes output of more than one line in the Editor (`extension_info:`,
`extension_log:`) writes the output buffer of the Workspace's Editor,
shown below its current window, and the keys stay where they were.

## What a command says

There is no message line, in the Editor or anywhere else. Each thing a
command has to say is one of:

- **Not said.** It confirms what the person just did and can see: a file
  written, read or reloaded, lines shifted, moved, copied, deleted or
  yanked, undo and redo at their end (the key does nothing), a language
  server restarted or stopped (the status bar shows it), a grep's count
  (the list is on screen).
- **An info notice** (`EditorController.say`, `level: "info"`): an answer
  the person asked for (`:=`, `:set key`, `:s///n`, a one-line `:g/…/p`
  or `:!`, a one-line output of any command) or a result the screen does
  not show (a substitution's count, a `:g` that matched nothing, no server to restart, a grep with no result or cut short, a
  file that became too large for its undo, what a language server tells
  the person). It is shown and kept as an error is: off the screen it
  stays in the notification history (`NOTICE_LEVELS` in
  `model/notice.ts`).
- **A state**, which is the status bar's, not a message: a macro being
  recorded and a pending operator or count (the mode item), a file that
  is new on disk (the file item), where the cursor is among a search's
  matches (the search item, `12/24`: it also says when a search went
  round the end of the file, which nothing else says).
- **An error**, which goes where "Feedback" below puts it.

A view of an extension page (`codeView`, `diffView`) says its engine's
words the same way (`ViewKeys`, `PageSurface.say`): nothing is drawn under
the view.

## Feedback: what a modern editor says, and where

The Editor keeps Vim's keys and modes, but it is a modern editor, not Vim:
what it says, and where, is what VS Code would say there.
An error of the engine's is Vim's number (`E486`) and its words apart
(`EditorError`, `model/vimErrors.ts`); `page/feedback.ts` decides by the
number where each goes, and the person is shown the words alone. Four places:

1. **Nothing.** Not an error at all: the key simply does nothing (`n` with
   no match, a mark that is not set, the end of the change list, the
   resume (`pickResume`) with no picker to resume). Vim's beep, without the beep.
   A key of Neovim's that the Editor does not have (`zf`, `gt`, `CTRL-W v`,
   `zg`) is not nothing: the first press of its kind says at the cursor that
   it is not here and what to do instead, the next ones nothing. They are
   one table (`core/absentKeys.ts`), which the parser asks only about keys
   no binding has, DevHub's or the person's. One that takes a motion, a
   mark or a shell command in Neovim (`zf`, `g'`, `!`) takes it here too,
   so what is typed after it is no command of its own: `zfap` leaves the
   text and the mode as they were.
2. **Where it happened.** A reply to what was typed, said in that widget:
   - **The search field** (`/`, `?`) says what the pattern finds as it is
     typed — `2/3` (the match it goes to among all of them), `0/0` in the
     error colour when there is none, `無効なパターン` for one that does
     not compile — as VS Code's find widget (`searchCount`). `<CR>` on no
     match closes it with nothing said; `n` / `N` then do nothing.
   - **The command line** (`:`): a line that failed opens again with what
     was typed, and why under the field, as a quick input's validation
     message (`LineOwner.reopenLine`); editing the line takes the
     note away.
   - **At the cursor**: a key in a window that cannot do what it asks
     (`K` with no hover, `gd` with no diagnostic, `g.` with no code action,
     `CTRL-]` with no definition, a change in a read-only buffer) says so in a float at the cursor, as VS Code's "No definition
     found"; it goes when the cursor moves or the text changes.
   - The picker, the file tree's root and an extension's view say their
     own failures in place.
3. **A notice.** A failure, or a state the person must know that no widget
   shows: DevHub's in-app notification (`notices.ts` → `report` /
   `resolve` in main, `main/shell/noticeBoard.ts`), each naming the file.
   A state that holds is a fact under a key, one notice while it holds and
   resolved when it no longer does; a one-off is an event. A button is a
   closure in the page that main runs back by the notice's handle. A notice
   with buttons — a question — stays on screen until it is answered or
   dismissed (`EditorNoticeWire.stays`, the notice board's `stays`); a
   one-off without buttons times out as any notice.
   **A buffer's file facts stand where the file is**: a conflict, a file
   gone, a write or a read that failed, a close its unsaved changes stopped
   are said over the last lines of every
   window that shows the buffer, with their answers, for as long as they
   hold (`BufferFiles.syncFileNotices`, `page/FileAsks.tsx`): a choice only
   the person can make does not leave by a clock. Its × puts it aside; the
   word in the status bar (`競合`) stays, and pressing it, or a `:w` that is
   refused for it, brings it back. One that begins where the person cannot
   see it (a tab or a Workspace behind, a buffer no window shows) is a page
   notice as well (`docs/page-notices.md`), of a window that shows it, else
   of the Editor's current one. Never also an Editor notice.
4. **A question.** A close that would lose unsaved changes asks over the
   text of the buffer that stops it, as its other file facts stand, its
   buttons the answers (保存して閉じる / 破棄して閉じる, or …開き直す for
   `:e`; `BufferFiles.askUnsaved`). It stands while its reason does: saved,
   read again (`:e!`), undone, or the window it was asked in moved on or
   closed, it goes; × puts it away. To save writes
   that buffer, whichever is current, and gives the command again (of
   several, `:qa` then asks about the next); to discard gives it with `!`
   (`discarding`). The error itself (`unsavedRefusal`), which a reader
   without the buttons gets, ends with how to go on:
   `(! を付けると変更を破棄します)`. A large file asks in the quick pick
   ([Large files](#large-files)); `:s///c` asks in its question.

**The words** are plain Japanese in DevHub's UI voice
([ui-glossary.md](ui-glossary.md)), naming the file where there is one:
`見つかりません: foo`, `引数が正しくありません`, `frob というコマンドはありません`,
`"a.txt" に保存していない変更があります`. Vim's codes
are beside them (`EditorError.code`), never in them. Main's reasons are worded the same way at their source
(`main/editorHost/files.ts`): `フォルダです`, `書き込めませんでした`, and
an OS error's reason (`EACCES`, `ENOSPC`, `EROFS`, …) as `plainReason`
says it, never the system's English.

What each says, by Vim's code (the core's wording, its code dropped):

| Code                                                                                              | What                                                                                          | From keys                                                              | From a `:` line                                |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------- |
| E486, E384, E385                                                                                  | the search found nothing                                                                      | nothing (the field said `0/0`)                                         | under the line (`:s`, `:g`, a `/pat/` address) |
| E35, E33, E30, E34                                                                                | no previous search, substitute, command line, shell command                                   | nothing                                                                | under the line                                 |
| E20, E78                                                                                          | a mark that is not set, an unknown mark                                                       | nothing                                                                | under the line                                 |
| E348, E349                                                                                        | no string / identifier at the cursor (`*`, `#`, `gd` as text)                                 | nothing                                                                | —                                              |
| E490                                                                                              | no fold                                                                                       | nothing                                                                | under the line                                 |
| E662, E663, E664                                                                                  | the change list's start, end, empty                                                           | nothing                                                                | under the line                                 |
| E748                                                                                              | the register is empty / no previous register (`@@`)                                           | nothing                                                                | under the line                                 |
| E85, E86, E23                                                                                     | no listed buffer, no such buffer, no alternate file                                           | nothing                                                                | under the line                                 |
| E21                                                                                               | a change in a read-only buffer                                                                | at the cursor, `読み取り専用のため変更できません`                      | under the line                                 |
| E353                                                                                              | a block register put / replace outside block visual mode                                      | at the cursor                                                          | under the line                                 |
| E354                                                                                              | an invalid register name                                                                      | at the cursor                                                          | under the line                                 |
| E223                                                                                              | a recursive mapping                                                                           | at the cursor                                                          | under the line                                 |
| E37, E89                                                                                          | unsaved changes (`:q`, `:qa`, `:e`, `:bd`, a window close)                                    | a notice with 保存して… / 破棄して…                                    | the same notice                                |
| E383                                                                                              | an invalid search pattern                                                                     | the search field says `無効なパターン`; `<CR>` opens it again with why | under the line                                 |
| E10, E14, E16, E146, E147, E464, E471, E474, E477, E481, E487, E488, E492, E499, E518, E521, E939 | a command line Vim does not take (a bad address, range, argument, option, an unknown command) | —                                                                      | under the line                                 |
| E13, E32, E45, E134, E139, E140, E141, E191, E194, E283, E93, E94, E516, E517                     | a command refused (a file there, no file name, no such buffer, a move into itself …)          | —                                                                      | under the line                                 |
| `<server>: …`, `… はどれも…を提供していません`, timeouts                                          | a language feature that has nothing or failed (`K`, `CTRL-]`, `gr`, `gR`, `=`)                | at the cursor                                                          | under the line                                 |
| DevHub's own, of no code (comment string, rename here, the edit applier)                          | a key's command that cannot run here                                                          | at the cursor                                                          | under the line                                 |
| 割込まれました                                                                                    | `CTRL-C` stopped a wait                                                                       | nothing                                                                | nothing                                        |

The page's own, each naming the file (`files.ts`); what stands under a
buffer's key is over the text of the windows showing that buffer (above),
the rest are DevHub's notices:

| What                                                                                                                                        | Where                                                                                                                                                                          | Buttons                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| The file changed on disk while the buffer was changed too (Vim's W12)                                                                       | a notice under `conflict:<buffer>`, resolved when the conflict is over (`:e!`, `:w!`, the disk back at the buffer's base, the buffer unloaded)                                 | 差分を見る, 再読み込み (`:e!`), 上書き保存 (`:w!`) |
| A clean buffer whose file changed                                                                                                           | reloaded at once, nothing said                                                                                                                                                 | —                                                  |
| The file was deleted on disk (E211)                                                                                                         | a notice under `gone:<buffer>`, resolved when it is written back or there again                                                                                                | 保存 (writes it back)                              |
| A write that failed (E212)                                                                                                                  | a notice under `write:<buffer>`, resolved when it is written                                                                                                                   | 再試行                                             |
| `:w` refused, the file changed meanwhile (E949)                                                                                             | at the cursor, naming `:w!` and `:e!`, and the choice comes up over the text; a notice (an event) when it was not the current window's buffer (`:wa`)                          | —                                                  |
| A buffer's read that failed (the machine, the connection)                                                                                   | in the text's place in every window that shows it; a notice under `read:<buffer>` when none does, or when the buffer has its text from a read before; resolved once it is read | 再試行 (`:e!`)                                     |
| A file not opened for what it is (a directory, binary, too large, the person said no)                                                       | in the text's place in every window that shows it, naming the file and why; a notice (an event) when none does                                                                 | それでも開く, when the person said no              |
| `:w {file}` onto a file that is there (E13)                                                                                                 | a notice (an event), as Save As asks                                                                                                                                           | 上書き                                             |
| `:r {file}` of a file that is not there (E484)                                                                                              | a notice (an event)                                                                                                                                                            | —                                                  |
| `[editor]` settings the Editor refused                                                                                                      | one notice at start, each refusal a line of its detail                                                                                                                         | —                                                  |
| A language server's `showMessage` error or warning, a failing background request, an extension host's anomaly, a workspace edit not applied | a notice (`serverFailures.ts` says a failing request once until it answers again)                                                                                              | —                                                  |

## Keys: what reaches Monaco

Keys reach the editor in two layers.

**Main, first** (`main/shell/keyboard.ts`, `before-input-event`). Main
answers `Cmd+Q` chords and the zoom keys (`docs/window-and-pages.md`,
"Chords are answered in main"). It `preventDefault`s them, so the page never
sees them. On DevHub's own pages main also turns `Cmd+Z/X/C/V/A` into
`webContents` editing commands (`editingCommands.ts`). An Editor region
is exempt from that (`main/shell/editingCommands.ts`, by the region that
has the keyboard): `Cmd+Z`,
`Cmd+Shift+Z`, `Cmd+C`, `Cmd+X` and `Cmd+A` reach the page as keydowns.
Paste stays a command, and arrives as a DOM `paste` event, which the page
takes ([below](#paste-and-the-mouse)).

**The page, next.** One `keydown` listener, on `window`, in the capture
phase, sees every key before Monaco's own listeners. It works like this:

1. If `event.isComposing`, `key === "Process"`, `key === "Dead"` or
   `keyCode === 229`, the key belongs to an IME composition. It is passed
   through, and only in insert or replace mode is the textarea writable for
   it.
2. Otherwise the key is turned into Vim notation and given to the engine. The
   listener calls `preventDefault()` + `stopPropagation()` on **every** key,
   whether the engine used it or not. Unknown keys are swallowed and never
   leak to Monaco's keybinding service. In insert mode a printable key is
   typed by the engine through the view's insert primitive `type(text)`,
   which runs Monaco's own `type` command. That keeps auto-indent and
   multi-cursor typing as they are, and every typed character still passes
   through the engine for `.`, macros and `".`.

**The command line is the exception to step 2.** The command line
(`:` `/` `?`) is an Editor of its own, with its own listener
(`lineEditor.ts`).

So the only input Monaco ever handles by itself is an IME composition in
insert or replace mode, plus the mouse. Its features that would bring their
own keys, widgets or menus are **not loaded at all**: in 0.58,
`editor/editor.api.js` is the core editor alone, and each feature (find, the
command palette, suggest, hover, the context menu, multi-cursor's
keybindings, the read-only message, folding, …) is a module of its own,
`monaco-editor/features/<name>/register.js`, loaded only by importing it.
The page imports only the features the Editor drives itself (folding, the
suggest widget, ghost text, semantic tokens), and only in
`src/editor/monaco/load.ts`, which is therefore the whole list. The core's own keybindings (select
all, undo, cursor moves) are still in the core, which is why the capture
listener has to take every key. The options a feature would read are set
off as well, so importing one later brings none of its keys or widgets
back (`monaco/options.ts`):
`contextmenu: false`, `quickSuggestions: false`,
`suggestOnTriggerCharacters: false`, `wordBasedSuggestions: "off"`,
`parameterHints: { enabled: false }`, `hover: { enabled: false }`,
`links: false`, `codeLens: false`, `lightbulb` off, `dragAndDrop: false`,
`tabFocusMode: false`, `find: { seedSearchStringFromSelection: "never" }`.
The find widget, the command palette and Monaco's own Cmd+D are not bundled,
and no key gets to Monaco anyway: the Electron test (`test/editor/`) counts
zero events at Monaco's textarea for every normal-mode key, and shows that
with the listener removed the same key (`Ctrl/Cmd+A`) does reach Monaco's
core.

**GUI keys the editor owns** (`core/actions/gui.ts`, `history.ts`): each
key of an entry is for every platform or for those it names (`EntryKey`,
the binding table's `on`, `docs/keybindings.md`). On the Mac they are
Command's, in every mode unless noted: `<D-s>` (`:w` in visual and insert
mode; in normal mode the last picker again), `<D-z>` / `<D-S-z>` (undo /
redo), `<D-c>` `<D-x>` `<D-v>` (the GUI clipboard, [Registers](#registers)),
`<D-a>` (the whole buffer in visual line mode), `<D-f>` (`/` in visual and
insert mode; in normal mode live grep), `<D-e>` `<D-t>` (the files, the
buffers, in the picker), `<D-d>` `<D-S-l>` `<D-M-Down>` `<D-M-Up>`
(cursors), insert mode's `<D-Right>` `<D-]>` `<D-[>` (ghost text). A key
may name its modes too (`{ keys, on, in }`): the Mac's `<D-s>` and `<D-f>`
are `guiWrite`'s and `guiSearch`'s in visual mode, `pickResume`'s and
`pickGrep`'s in normal mode. On Windows and Linux they are Control's where
the mode has no Vim key on it, as an editor with Vim's keys there has
them, and Vim's Control keys stay:

| Act        | Normal, visual                        | Insert, replace                            |
| ---------- | ------------------------------------- | ------------------------------------------ |
| undo, redo | `<C-z>`, `<C-S-z>` (and `u`, `<C-r>`) | `<C-z>`, `<C-S-z>`                         |
| write      | `<C-s>`                               | `<C-s>` (the signature help keeps `<M-i>`) |
| search     | none: `<C-f>` is page down            | `<C-f>`                                    |
| paste      | none: `<C-v>` is the visual block     | `<C-v>`                                    |
| select all | none: `<C-a>` is increment            | none: `<C-a>` types the last insert again  |
| copy       | none: `<C-c>` cancels                 | none: `<C-c>` cancels                      |
| cut        | none: `<C-x>` is decrement            | none: `<C-x>` begins `<C-x><C-o>`          |

Where every Control letter of an act is Vim's in normal mode, the act is
Control and Shift, as a terminal's own keys are beside its program's:

| Act                      | Windows, Linux (normal)                                                  |
| ------------------------ | ------------------------------------------------------------------------ |
| the pickers              | `<C-S-e>` files, `<C-S-f>` live grep, `<C-S-t>` buffers, `<C-S-s>` again |
| cursors                  | `<C-S-l>` (`gB`); `gb`                                                   |
| a cursor below / above   | `<C-M-Down>` `<C-M-Up>` (Windows), `<M-S-Down>` `<M-S-Up>` (Linux)       |
| ghost text: a word of it | none: `<C-Right>` is insert mode's WORD forward; `<M-]>` `<M-[>` cycle   |

Every act also has a key of its own on every platform (`ACT_KEYS`:
`<Cut>` `<Copy>` `<Paste>` `<SelectAll>` `<Save>` `<Find>`), which no key
event reads as: the clipboard's events and the edit menu type it, and
insert mode's GUI keys are `CTRL-O` and it. So an act with no chord on a
platform is still the menu's and the clipboard's. A row of the person's
gives any act a chord on any platform. Any other Cmd key is swallowed by
the editor, so later commands of main's can take it without colliding with
anything.

**CTRL keys are Vim's** (but the GUI keys above off the Mac): `CTRL-W`
windows, `CTRL-R` redo, `CTRL-O` jumps, `CTRL-V` block and so on. A Mac's
Cmd and Ctrl are separate keys, so there is no conflict. (In a picker's
field, any key its line does not own is the field's: the platform's paste,
`Shift+Insert` on Linux, its cursor keys. A command line's paste, by its
event or by any key bound to the act, is one line: `page/linePaste.ts`,
`docs/keybindings.md` "The command line".)

### Paste and the mouse

- `paste`, `copy` and `cut` DOM events are taken in the capture phase on
  `window`, `preventDefault`ed, and given to the engine as the GUI paste,
  copy or cut for the current mode: the acts' own keys `<Paste>`, `<Copy>`
  and `<Cut>` (bound in every mode on every platform;
  `monaco/input.ts`). A paste's text goes to the page's
  clipboard copy first. A cancelled copy or cut writes its event's data to
  the system clipboard, so the event is given the page's copy after the
  engine has run, rather than nothing. Monaco never sees them. A drop is
  refused outside insert mode; in insert mode its text is typed
  through `type` and given to the engine as a commit.
- The mouse is Monaco's. A click, a drag or an Alt+click changes Monaco's
  selections. The adapter reports them (`onDidChangeCursorSelection`, source
  `mouse`). The engine clamps them by the caret rule, and a non-empty drag
  enters visual mode. Monaco's selection ends are exclusive, so the end a
  drag reaches is moved back one grapheme (`monaco/mouse.ts`), and shown
  forward again: a drag over a single grapheme is still a caret, and enters
  visual mode once it covers two. A click puts Monaco's caret on the nearest
  boundary, so a click on the right half of a character lands on the next
  one. Alt+click keeps Monaco's primary where it was. Keyboard-only use is the primary path, and nothing
  needs the pointer. Everything else the mouse does is [The mouse](#the-mouse).

### Insert mode's cursor keys

As Vim's (`:help ins-special-special`), each a move of every cursor that
starts the insert again where they land (`InsertContext.restartInsert`:
the undo step is broken, and `.` repeats only what was typed after the
last move, as `i` would): `<Left>` `<Right>` (across lines as 'whichwrap'
says, `[` `]`), `<Up>` `<Down>` (keeping the column the cursor wants),
`<Home>` `<End>`, `<C-Home>` `<C-End>`, `<S-Left>` `<S-Right>` (a word,
`b` / `w`), `<C-Left>` `<C-Right>` (a WORD, `B` / `W`), `<PageUp>`
`<PageDown>` and `<S-Up>` `<S-Down>` (a page, the cursor kept in the
window) (`core/insert/move.ts`). Normal and visual mode have the shifted
and CTRL ones too, as Vim's are, as more keys of the motions and the
scroll they stand for (`w` `b` `W` `B` `gg` `G`, `<C-b>` `<C-f>`),
so an operator takes them as it takes those. A Mac's Option+arrow is
`<M-Left>` whatever `mac_option_is_meta` says, since an arrow types no
character (`monaco/keys.ts`), and is `<C-Left>`'s WORD move, as MacVim's;
`Cmd+Option+Down` is `<D-M-Down>`, a cursor on the line below. There is no select mode
and no shift-selection: Shift+arrows move by words and pages, as in Vim.

## The mouse

The keyboard is the primary path; the mouse does what a modern GUI editor's
does, on Vim's model. What it does is always one of the
engine's own commands, so the keyboard and the mouse cannot disagree.

**In the text** (`monaco/mouse.ts`, `Engine.handleViewCursors`):

- A click puts the cursor there; in visual mode it leaves visual mode.
  A click into another window makes that window current first.
- A drag selects: visual mode. A double-click selects a word (visual
  mode), a triple-click a line (visual line mode, as Vim's), a quadruple
  click the buffer. Shift+click extends the selection from where it was.
  Dragging past the window's edge scrolls it (Monaco's autoscroll).
- In insert mode a drag or a double-click is visual mode for one command,
  as `CTRL-O v` is (Vim's `(insert) VISUAL`): its command, or `<Esc>`, or a
  click, goes back to the insert.
- Alt+click adds a cursor. Shift+Alt+drag is Monaco's column
  selection, which reaches the engine as one cursor per line, each with its
  selection; it is not Vim's visual block mode (Monaco leaves out a line
  too short to reach the column, so the block's extent is not known).
- The middle button does nothing in the text (no X primary-selection paste,
  no column selection): a Mac has neither. Nor does it paste anywhere else
  in the Editor: on Linux Chromium would paste the primary selection into
  the editor's input after a middle click elsewhere (`mount.tsx`).
- The wheel and a trackpad scroll the window under the pointer, without
  making it current.
- A right-click opens the edit menu (`page/editMenu.ts`), outside the
  selection after moving the cursor there (Vim's `popup_setpos`): the
  clipboard's acts and select all, then the language server's (definition,
  references, rename, code action), then the diagnostics at the cursor and
  the Workspace's. An item is an act the Editor has: its title is the
  act's, the keys shown on it are those bound to it now (a chord in the
  menu's key column, a sequence such as `gr` after the title), and it runs
  the act by its name, whatever the keys are bound to. A code action from
  visual mode is asked for the selection; the other normal-mode acts leave
  visual mode first. An item is
  greyed when it could not work: cutting, pasting and renaming in a
  read-only buffer, a language server's item when no server of the buffer
  provides it. It is a native menu (`showContextMenu`, as the Sidebar's
  rows have), drawn by DevHub; an extension's entries would join it after a
  separator (`editMenu`'s `extra`), though the manifest has no such
  contribution yet.

**Between windows, on the tab strip, on a title**: the tree's, as for
every pane (`docs/decisions/layout.md`): a border dragged or
double-clicked, a tab pressed, closed or dragged are pane commands, and a
press on a window makes its place the focused one. A tab closed by the
pointer that would lose an Editor buffer's changes is refused by the
close rule and asked about, as any refused close by the person is.

**Scrollbars** (`monaco/options.ts`): each window has a vertical scrollbar
over the text at its right edge, 8px, that shows while the window scrolls
or the pointer is over it and fades otherwise (Monaco's `auto`), a rounded
slider in the theme's scrollbar colours. The slider drags; a press in the
track pages (`scrollByPage`). A horizontal one appears only with
`'nowrap'`. No marks on the track (search matches, diagnostics,
changes): DevHub draws no coloured bars at the side, and the overview
ruler stays off.

**The status bar**'s items that have more to say are pressable (washed
under the pointer, as VS Code's): each one's detail is its tooltip, and a
press runs the command line that shows it — the diagnostics `:diagnostics`,
the language and a server `:lsp info` (or the palette command its part
declares, `statusCommand`) — so the same is reached by name from the keys and
the `devhub` CLI. A press never takes the focus from the editor, except one
that opens a card: a server whose extension declares `statusPage` opens its
page in the card over the word, which takes the keys while it is open and
gives them back to the editor when it closes by Escape or a second press
(`docs/extensions.md`, "A click on a server's word").

## IME and Japanese input

Composition must work in insert mode, and an IME must never take over
normal mode.

**Primary: an input that cannot be edited outside insert mode.** Monaco is
created with `editContext: false`, so it takes input through its textarea.
In Monaco 0.58 the native EditContext is the default, and its `domReadOnly`
is not applied to the EditContext. Outside insert
and replace mode the adapter sets `readOnly: true, domReadOnly: true`. The
textarea then really is `readonly` (the Electron test checks it). On macOS
the system then has no text input client to give keys to, so a Japanese
input source sends `j`, `d`, `:` as ordinary keydowns with their characters,
as it does on any page without a focused text field. Entering insert mode
makes the textarea writable again, and the input source the person had is
active at once. DevHub never switches input sources for this.

**Fallback.** If a composition commit does arrive outside insert mode (a
platform that ignores `readonly`, or a key in the gap while the mode
changes), the engine uses it only as a character argument: `f` `t` `F` `T`
`r` `m` `'` `` ` `` `"` `@` `q`. So `f` followed by `あ` finds `あ`. Otherwise the commit is dropped, and the
model is never changed. As in the terminal (`model/ime.ts`), Chromium sends an `input` _and_ a `compositionend`
for one commit, and only the second is acted on. There is a test for no
double input.

**Alternative if the primary fails on a Mac.** In non-insert modes, move the
keyboard focus to a non-editable focus sink in the window (a `tabindex=-1`
element), and give it back to the textarea on entering insert mode. Carets
outside insert mode are DevHub's decorations already, so they do not depend
on where Monaco's focus is.

**To verify on a Mac** (this cannot be checked on Linux): Kotoeri and Google
Japanese Input in romaji mode; normal mode `jjj dd :w` with the input source
on 日本語; `i` then 日本語 converted and committed; `<Esc>` with a
composition in progress (it should end the composition first, then leave
insert mode); `f` + `あ`; the candidate window placed at the caret; `R`
replace mode with IME; three cursors with IME (Monaco types the commit at
each one); kana input (keys arrive as kana in normal mode: the engine maps
none of them, so they cancel what is pending); the first key of a
composition arriving as `Process` / `keyCode 229` in insert mode and never
being `preventDefault`ed, so the IME still starts; dead keys in insert mode
(Option+e then e gives é).

**Scrolling while composing is Monaco's.** A composition is typed into the
model by Monaco, not by the engine, so while it lasts the window scrolls by
Monaco's rules (`TextAreaEditContext`: a `revealRange` as the composition
starts, then the cursor kept in view as it grows), which keep
`cursorSurroundingLines` ('scrolloff') rows each side as the engine's own
reveal does. On a soft-wrapped line, a composition that pushes the line onto
a new row scrolls by that row only when the row would fall below the
window's last line, or into its 'scrolloff' rows; the engine reveals again
only at the commit. Checked in Chromium on Linux on Monaco 0.58 with these
options and a synthetic composition (`Input.imeSetComposition`): textarea
and EditContext alike, `wrappingIndent` `same` or `none`,
`wrappingStrategy` `advanced` or `simple`, the line ending anywhere along a
wrapped row and the host nested in `overflow: hidden` boxes as on the page,
it scrolls as plain typing does and not at all mid-window; no box around
the editor moved. A real macOS input method has not been checked. VS Code
runs the same code (`vs/editor/browser/controller/editContext/textArea/`
`textAreaEditContext.ts`).

## The view: Monaco

**The engine works on model (logical) positions only.** Wrapping, folding
and layout belong to the view. Anything that depends on the display goes
through the engine-side `View` interface, which the Monaco adapter
implements:

- `gj` / `gk`, `g0` / `g$` / `gm` / `g^`, `H` / `M` / `L`
- `CTRL-D` / `CTRL-U`, `CTRL-F` / `CTRL-B` (`<PageDown>` / `<PageUp>`),
  `CTRL-E` / `CTRL-Y`
- `zt` / `zz` / `zb`
- `j` / `k` with curswant

```ts
/** Display geometry of one window. Lines here are VIEW lines (after wrapping and folding). */
interface View {
  modelToView(p: Pos): RowPos; // { viewLine, column } in view coordinates
  viewToModel(p: RowPos): Pos;
  viewLineCount(): number;
  /** The model range a view line shows (one screen row of a wrapped line). */
  viewLineRange(viewLine: number): Range;
  visibleViewLines(): { first: number; last: number }; // fully visible rows
  /** Horizontal visual x (px from the text's left edge) of a position. */
  xOf(p: Pos): number;
  /** The position on a view line nearest to a visual x: curswant, g0/g$/gm. */
  positionAtX(viewLine: number, x: number): Pos;
  windowRows(): number; // the window's height in rows, not fewer near EOF (CTRL-D/U)
  textAreaWidth(): number; // in xOf's units (gm: half a screen)
  cellWidth(): number; // one cell (a space) in xOf's units ({N}|'s curswant)
}
```

In `MonacoView` the conversions are Monaco's ViewModel
`coordinatesConverter`, which is internal API (`editor._getViewModel()`).
Every use of it is confined to **one file**, `monaco/viewGeometry.ts`, so a
Monaco upgrade breaks one place, and the Electron tests catch it. The x
measurements come from `editor.getOffsetForColumn` (DOM-measured, as
drawn), from the left edge of the row's text; `positionAtX` measures the
row's grapheme starts with the same call, so it inverts `xOf` exactly.
Monaco measures only rendered rows, and the engine asks about rows off the
screen as a matter of course (`j` on the last visible row, the cursors an
undo restores), so for such a row the adapter scrolls the editor to it,
measures and scrolls back, synchronously (no frame is drawn in between;
only scroll listeners see it). A row it still cannot measure throws. Monaco runs with
`wrappingStrategy: "advanced"`, which measures wrap points in the DOM, so a
proportional font wraps where it is drawn; for a model of up to 2,000 lines
and 256 KB only, since Monaco measures every line when an editor takes the
model, and past that with `"simple"` (by character count, VS Code's
default; [Large files](#large-files)), with `wordWrap: "on"` (Vim's
'wrap') and `wrappingIndent: "none"` (Vim's 'nobreakindent': a wrapped row
starts at the left edge).

**Tests.** vitest uses `FakeView`: monospace, a fixed wrap width, one x unit
per cell, tab to 'tabstop', wide CJK two cells. Real wrapping and pixel
behaviour (proportional fonts, `advanced` wrapping, mixed-width lines, folded
regions) are covered by Electron integration tests on `MonacoView`.

`WindowView` extends `View` with what the engine asks a window to do.
`MonacoView` implements it, and `FakeView` implements it for tests:

```ts
interface WindowView extends View {
  /** Draw these cursors (outside insert mode: DevHub's block carets; visual: selections too). */
  showCursors(set: CursorSet, mode: Mode): void;
  setHighlights(
    kind: "search" | "incsearch" | "substitute" | "yank",
    ranges: readonly Range[],
  ): void;
  scrollToViewLine(viewLine: number, at: "top" | "center" | "bottom"): void;
  scrollByViewLines(n: number): void; // CTRL-E CTRL-Y; CTRL-D and CTRL-F move by windowRows
  reveal(pos: Pos, how: "minimal" | "place" | "centerIfOutside"): void;
  /** Insert-mode primitives: Monaco's own commands at every Monaco selection. */
  insert: {
    type(text: string): void;
    newline(): void;
    deleteLeft(): void;
    deleteRight(): void;
    tab(): void;
    outdent(): void;
    cursors(): CursorSet;
  };
  setInputEditable(editable: boolean): void; // the IME switch
}
```

**Scrolling animates**, as VS Code's `editor.smoothScrolling`.
**A place opened from outside the text** (a file link, a picker's or a result
list's row, a definition, a diagnostic's row, `devhub <file>:<line>`) stands in
the middle of the window, as after `zz`, unless its line is in view already with
five lines around it: then nothing scrolls. The person's own moves (`G`, `n`,
`]d`, `CTRL-O`) scroll as little as it takes. It is one rule,
`WindowView.reveal`'s `"place"`: whoever opens says so with the `placeCursor`
effect or, within the buffer, `EngineCore.arrive`
([decision 7](decisions/editor.md)).

Every scroll the engine asks for (`scrollToViewLine`, `scrollByViewLines`,
`reveal`: `CTRL-D CTRL-U CTRL-F CTRL-B CTRL-E CTRL-Y`, `zt zz zb z<CR> z. z-`,
and `gg G` `:{n}` a search `n` or a jump that reveals a line off the window)
is Monaco's smooth scroll (`ScrollType.Smooth`: 125 ms, ease-out cubic);
the mouse wheel is Monaco's smooth wheel (a physical wheel's notches,
`mouseWheelScrollSensitivity` at its default), and a trackpad scrolls as it
is moved. `H M L` move the cursor and never scroll: with a count too they
keep `editor.scroll_off` rows from the window's edges (none at the file's
first and last row), but not for an operator, as in Vim: `dH` is from the
window's first line. Whether anything
animates is the editor's `smoothScrolling`: the global setting
`editor.scroll_animation` (on by default; Vim's 'smoothscroll' is something
else), and off whatever it says while the OS asks for reduced
motion (`prefers-reduced-motion`, followed as it changes); off, every
scroll lands in the frame it is asked for. The rules:

- **The engine reads the window where it is going.** `visibleViewLines` is
  the rows at Monaco's _future_ scroll top (the animation's target,
  `viewLayout.getFutureViewport()`), so a key pressed mid-animation computes
  from where the last command put the window: `CTRL-D CTRL-D` typed quickly
  lands exactly two half windows down, `H` right after `zt` is the new top.
  The page's own reads (`<Esc>` after an incsearch going back) use the target
  too (`ViewGeometry.targetScrollTop`).
- **A scroll asked for while one runs retargets it** (Monaco's `Scrollable`:
  a new animation from where the window is drawn to the new target), so a
  held `CTRL-D` never queues lag behind the keys. The measuring scroll of an
  off-screen row (above) ends a running animation; it is started again to
  the same target.
- **The carets move with the text.** They are decorations on it, drawn in
  every frame where the text is (the Electron test samples each frame of a
  `CTRL-D`).
- **A reveal scrolls as little as it takes**, the window's own rather than
  Monaco's `revealPosition` (which keeps one row more below, so `L` or `j`
  onto the last row scrolled a row): only when the row is not on the window
  with 'scrolloff' rows each side (fewer where the file begins or ends on
  screen: `cursorRows`, the rule by which a scroll that would leave the
  cursor outside takes it along); a reveal of one row is immediate (Monaco's
  own rule, so `j` held on the last row never trails). Monaco's sticky-scroll
  option is off: not loaded, it still padded every reveal by five rows.
- **A big jump** (more than 2.5 windows: `G`, `gg`, `:{n}`, a search far
  away) animates only its first and last three quarters of a window, the
  middle skipped, in the same 125 ms (Monaco's, as in VS Code), so a jump of
  many screens costs a few frames, in a large file too.

**Folding.** The folds are Monaco's indentation folding (`foldingStrategy:
"indentation"`, `features/folding/register.js` loaded in `monaco/load.ts`,
no gutter controls: Vim's `foldcolumn=0`). `View` has one addition for it,
`WindowView.folding` (`Folding`): `regions()` (every fold as `start`,
`end`, `collapsed`, by its first line) and `setCollapsed(startLines,
collapsed)`. Which fold "is under the cursor" and what `zo zc za zR zM zj zk
[z ]z` do with the list are the core's (`actions/fold.ts`); the keys act per
cursor and fail with E490 only where no cursor is in a fold. A cursor on a line
a closed fold hides moves to the fold's first line, because the engine owns the
cursors and Monaco would otherwise open the fold under it. `monaco/viewFolding.ts`
brings Monaco's `FoldingModel` up to date synchronously on every call (Monaco's
own recomputation is debounced 200 ms, too late for `ddzc` in a macro). `FakeView`
implements the same indentation rule and hides collapsed lines from its geometry.
A closed fold is one line (`closedFold.ts`), as in Vim, to `j` `k` `+ - _`
(the cursor stops on its first line and the next step leaves it), to a doubled
operator's count, and to every linewise target: `dd` `yy` `>>` `gcc` `Vd` on
one, or `dj` from above it, take all its lines, and lines put after it go below
it. Not as in Vim: characters are taken as they are shown (`x` `D` `dw` on its
first line do not take the lines it hides), and an ex command's lines are those
it names (`:d` there is one line). No `zf` / `zd` / manual folds
(`absentKeys.ts`).

**Who owns the cursors depends on the mode.** In insert and replace mode
Monaco's cursor controller is the authority: Monaco moves the cursors as text
is typed, and the adapter reads them back after each primitive. In every
other mode the engine is the authority and pushes its `CursorSet` to Monaco.

**Carets are DevHub's outside insert mode.** Monaco's own caret is hidden,
and every cursor is drawn as a block decoration on its grapheme. Visual
selections are Monaco selections with the engine's exact (inclusive) ends.
It is decoration and CSS only: Monaco is never patched.

**Bundling**: `monaco-editor/editor/editor.api.js` (in 0.58 the
package's `exports` maps `./*` to `esm/vs/*`), plus every Monarch grammar
Monaco ships (`monaco-editor/languages/definitions/<id>/register.js`), each
loaded the first time a buffer is in its language. 0.58 has no Monarch
grammar for json (only the language service in
`monaco-editor/languages/features/json`, which brings a worker of its own)
and none for toml, nim or a commit message: DevHub has small grammars of its
own for those (`monaco/grammars/`). It also needs
`editor.worker.js?worker` and
`self.MonacoEnvironment = { getWorker: () => new EditorWorker() }`. No
language service workers (ts, json, css, html) are loaded: language
features come through LSP. The page's CSP is
`default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'`.
Monaco injects style elements, hence `'unsafe-inline'` for styles only. `data:` fonts are allowed for KaTeX's fonts, which the conversation renderer's
stylesheet inlines (floats draw hover Markdown with it). The Editor runs
under the window's document's CSP (`index.html`, a meta tag, which
`served()` preserves); `test/editor/page.html` carries the same words.
There is no CDN, AMD loader or `@monaco-editor/loader`.

**Theme.** `model/themes/monacoTheme.ts` builds `IStandaloneThemeData` from
DevHub's theme through `editorRoles()` (`docs/themes.md`, "The Editor's
colours"), as VS Code's themes are: workbench colours by their ids and token colours by
TextMate scopes. The Monarch token names map onto those scopes
(`MONARCH_SCOPES`). The page defines the theme from
the first theme it is told about, **before** it creates an editor, so no
frame is ever drawn in Monaco's default theme (a visual-stability scenario
checks this). It is redefined on `onTheme`. The font is DevHub's monospace
family (`model/fontFamily.ts`).

**DevHub's UI rules** hold for this page as for every other:

- The pointer rule is written once in `shell/styles/tokens.css` and
  checked by `styles/cursor.test.ts`: the arrow over controls, never
  `cursor: pointer`. Monaco's stylesheet brings 23 `cursor:pointer` rules
  (scrollbar arrows, hover links, select boxes). `editor/page/editor.css`
  resets them, and the cursor test is extended to cover this page.
- No coloured bars at the side: the glyph margin, the overview ruler, the
  minimap and `renderLineHighlight: "gutter"` are all off.
- Monaco's focus outline is removed. With splits, the current window is
  shown by its title (the text's ink; the others' dimmed).
- Keyboard first: every action has a key, and nothing needs the pointer.

## Files on the Workspace's machine

`main/editorHost/` holds one `EditorFiles` per Workspace. It works on the
Workspace's `Runtime` (`runtimeById`), so an SSH Workspace edits the files on its
host:

- **One act, one command**: a read and a write are each one command on the
  file's machine (`Runtime.readFile`, `Runtime.saveFile`), so one round trip
  over SSH, one `docker exec` in a container, and no child process on this
  Mac while its disk answers, where Node does the same (`main/runtime/wholeFile.ts`; the two
  scripts for the other machines are in `wholeFileScripts.ts`). All that can
  stand in the way is looked at in that one command: nothing there, a
  folder, a device or a pipe, too large, no permission, changed. A listing
  is one command too. The path, the sizes and the hashes are the scripts'
  arguments and the bytes are stdin and stdout, so no name is ever read by a
  shell; the scripts use only what GNU of any age, BusyBox and macOS share.
- **Read**: up to 256 MiB, and on another machine past 10 MB
  only once the person says so ([Large files](#large-files)); of a file past
  either, only its size is sent. The bytes become text in DevHub,
  whichever machine they are on ([Encodings](#encodings)); a binary file,
  or one in no encoding the Editor reads, is refused, and its window says
  so in the text's place. The BOM and CRLF line ends are kept as the file had them
  (`:set editor.line_ending` / `:set editor.bom`). The read returns the
  text, its encoding and a `sha256` of the bytes.
- **Write**: `:w` sends the text and the hash the buffer was read at. The
  file's machine takes its hash (`sha256sum`, or `shasum -a 256`: the file
  is not read over the link), and if it is different, the write is refused
  with a notice that the file changed since it was read (Vim's E949), and
  `:w!` overwrites. Otherwise the text is written into the file that is
  there, which keeps its mode, owner and links, and the new
  hash is returned. The look and the write are next to each other in one
  command; another program that writes between the two is not seen, as this
  does not try to be a lock. **A lost connection** never leaves half a file:
  on another machine the text is first put aside in its `$TMPDIR`
  (`devhub-save.*`, readable by its owner alone, removed at the end) and
  counted, and the file is touched only once all of it is there. From then
  on the save goes through without the connection. The page is told that no
  answer came and that the file is one or the other; the same `:w` again
  settles it, and is not refused when it finds its text there.
  `:w {file}`, `:w >>`, `:[range]w`, `:sav` and `:r` are Vim's
  (`E13`, `E139`, `E140`, `E484`). An append is the file as it was read, whatever
  its size, and the lines, written only over that: `:w! >>` too never
  replaces what it did not read.
  A buffer has one write under way: a `:w` typed meanwhile goes after it,
  over what it left, and only the last of those that wait is written.
- **The final line end** is Vim's ('eol', 'fixeol';
  `page/files.ts` `bufferText`, `writtenText`): it ends the last line, it
  is not a line of its own. A file `a\nb\n` is a buffer of two lines, `G`
  lands on `b`, and `:w` writes `a\nb\n` back; `o` and text then `:w`
  adds one ended line. A file read without one ('noeol') is written with
  one, as Vim's default 'fixeol' does, and without one under
  `:set editor.fix_end_of_line false`. A buffer read as no lines (an empty
  file, or none) and left empty writes nothing; a file of one line end
  alone (`\n`) is one empty line and is written back as it was. The one
  difference from Vim: Monaco cannot tell a buffer of no lines from one of
  one empty line, so deleting every line of a file that had text writes one
  line end, where Vim writes nothing. The language servers and extensions
  are given the buffer's lines, every one ended (`hosts.ts` `asFileText`),
  also where `:w` leaves the last line end out (an extension is told that
  beside the text, `finalLineEnd`): what `:w` writes changes with settings,
  which no change of the text would tell them; an edit a server makes through that final line end is the
  buffer's end (`core/buffer.ts` `fromDocument`, for formatting and
  workspace edits).
  The hash is of the file's bytes, as its machine's `sha256sum` takes it,
  whatever the encoding. A file buffer's model is made empty and made
  again from its text when it is read (Monaco decides a model's large-file
  mode only when it makes it). Until then nothing shows or changes the
  empty one: its window is the wait for the file (`UnreadWindows.tsx`;
  `docs/design-language.md`, "The wait").
- **Typing at a file being read** (`page/heldTyping.ts`; what waits is
  `core/unread.ts`'s answer): text, and commands on
  the text, are held and given to the file, in order, once it is read. A
  command apart from the text runs at once, so a file that does not come can
  always be left: `:q`, `:e other`, `:b`, `]b`, `CTRL-^`, a split, a tab, a
  picker, a command of DevHub's or an extension's a key is bound to. Which
  those are is each command's own declaration (`apart` in the registry); a
  line or a binding of several is apart when all of them are. The command
  line itself opens at once. After a held command that starts an insert
  (`inserts`) what is typed is text, `:q` too, until `<Esc>`. Leaving the
  file (another buffer in the window, another window current, the window
  closed) drops what was held for it.
- **A file that does not come**: a read ends by itself on every machine, this
  one included (60 s for its machine to begin, then two minutes or 128 KiB/s
  for its bytes: `main/runtime/wholeFile.ts`). On this machine what the disk
  has not answered is let go, holds at most two of Node's four file threads,
  and what it says later is dropped (`main/runtime/fileThreads.ts`). A save
  has two minutes or 128 KiB/s on every machine, then says that the file is
  as it was or saved whole, and to save again. A read that failed, or was
  refused for what the file is, is said in the text's place, with 再試行 (or
  それでも開く) where another read may go otherwise; `:e` is the same. What
  was typed at it is dropped, and said to be.
- **Watching**: locally, `fs.watch` on the directory of each loaded buffer.
  On SSH, a poll at the host's cadence (`RuntimeCadence`), as Review does,
  since `Runtime` gives no remote watch. A round is one command however many
  are open: it says the hash of each file, and of each open folder's listing,
  and only one that is not as the page has it is then read. A round also
  begins when the window comes to the front or the keyboard to another region,
  unless one ended within the cadence's
  `repositoryFocusRefreshMinIntervalMs`. Only loaded
  buffers are watched or polled. A local watch that ends (its folder removed
  or replaced, the system's limit, a disk gone) begins again by itself after a
  growing pause, and everything in the folder is read then; one that cannot
  is a notice, and the folder is read about once a minute meanwhile. The file
  tree's folders, a checkout's git directory and the settings files are
  followed by the same part (`main/runtime/followedFolder.ts`). A poll of
  another machine goes on by itself, and looks at once when the machine is
  back. While it does not answer, what is shown stays, the open files and the
  tree's rows alike: a look that could not read is no change, and that the
  machine is silent is said of the machine.
- **External change** (an Agent edited an open file):

| Buffer     | Disk changed | What happens                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unmodified | Changed      | **Reloaded at once**, as Vim with 'autoread'. The new text is applied as a minimal line diff, so cursors, marks and folds outside the changed lines stay where they are. It is one undo step, so `u` shows what the Agent changed.                                                                              |
| Modified   | Changed      | **Conflict**, without merging. The buffer is flagged (`競合` in the status line), and the choice stands over its text under `conflict:<buffer>` until it is made: 差分を見る (below), 再読み込み (`:e!`, the disk version; your changes stay one `u` away) or 上書き保存 (`:w!`). `:w` is refused at the cursor |
| Either     | Deleted      | A notice under `gone:<buffer>` that the file was deleted, with 保存. The buffer is kept and marked modified; a conflict ends (there is no disk version left to conflict with). `:w` writes it back, and the notice resolves                                                                                     |
| Untitled   | —            | Not watched                                                                                                                                                                                                                                                                                                     |

- **差分を見る** (`page/diskDiff/`): the file as it is on disk, left, beside
  what the person has, right, over the text of the window that shows it (the
  current one first), on the `diffView` extension pages draw
  (`docs/extensions.md` "Code in a page"), the cursor on its first change. Nothing is
  taken or written by looking. Its keys are that view's read-only Vim (`g?`
  lists them; `<Tab>` the other side, at the line beside) with `]c` `[c` from change to change
  and `q` to put it away, and `find_in_page` searches it; `:` and `CTRL-W` stay the window's, so `:w!` and
  `:e!` answer it too. The question's answers are in its toolbar, in place of
  the notice. The status bar speaks of it: which side the cursor is on
  (`差分: ディスク側`), where, and its search. Both sides are what they are now, and it ends with the conflict.
- **Shell commands** (in the Workspace's toolchain, its container else its machine, and `:machine {cmd}` runs one on
  the machine instead: `container-workspaces.md`). The
  command runs as `runtime.exec({ argv: [$SHELL, "-c", cmd], cwd: root,
stdin })`. `ExecRequest` already carries `stdin` and `cancel`:
  - `:{range}!cmd` filters the lines.
  - `:r !cmd` reads the command's output.
  - `:[range]w !cmd` gives lines to the command as input.
  - `:!cmd` runs without a terminal and shows its output in the `:!`
    output buffer ([Command output](#command-output)), which is what
    Neovim's GUIs do. Interactive programs belong in the terminal.
  - `%` with a file name's modifiers (below), `!` (the previous
    command) and `\%` `\!` work, `%` always one word: a file's name (`[slug].tsx`, `a b.ts`, `$(x).ts`) is
    given to the command in a variable of the shell and never read as shell
    text, with quotes around the `%` or none.
  - `CTRL-C` cancels a running command, and a filter that is cancelled
    changes nothing.
- **File names**: relative to the Workspace's folder (Vim's cwd). `/…` is
  absolute on the Workspace's machine, `~` is that machine's home
  (`runtime.home()`), and `%` takes Vim's
  modifiers (`:p :. :~ :h :t :r :e`, one after another). `:e` of a path that does not
  exist opens a new buffer for that path. Tab completion lists the typed
  directory (`runtime.readdir`).
- **Closing with unsaved buffers.** A pane or a tab closed by the person's
  hand, whose last window on a modified buffer goes with it, asks:
  保存して閉じる writes what would be lost first and closes only once all of it
  is written (offered where every one is a named file: what Return takes),
  保存せずに閉じる drops it, キャンセル keeps the pane. It is the one closing
  question (`docs/window-and-pages.md`, "A close asks once, then acts"). When a Workspace closes, its modified
  buffers — as its Editor last said them, else as hot exit keeps them, before
  the Editor of this run has started — are listed in the close's
  one question (`docs/window-and-pages.md`, "A close asks once, then acts").
  保存して閉じる is there too, for all of them, shown in a window or not. It is
  not offered where one has no file name (the question says which, and how to
  keep it) or where the folder goes with the close.
  They are never dropped without a question, and DevHub closes no Workspace by
  itself while there are any. Quitting DevHub asks nothing
  about them, since they survive the restart ([Hot exit](#hot-exit)).

### Hot exit

Unsaved buffers survive a restart of DevHub, and `:restart`, as VS Code's hot
exit and its working-copy backups. Main keeps, per
Workspace, a backup of each modified buffer: one file per buffer,
`<userData>/editor-hot-exit/<workspace>/<n>.backup`, the directory named by
a hash of the Workspace's folder and machine (`main/editorHost/hotExit.ts`).
A backup is a header line, the JSON of which buffer it is (its number, and
its path or that it is untitled), the hash of the disk version it was read
at, its BOM, its primary cursor, the text's length (so a file cut short is
told and moved aside) and when it was written, and then the text. It is
written whole or not at all, a chunk at a time (`model/atomicFile.ts`), mode
0600 in a 0700 directory.

The page sends only the buffer that changed (by its model's version: a
cursor move alone sends nothing), as its model's snapshot chunks
(`createSnapshot`, so no one string of the text is made), VS Code's 1 s
after its last change and a second more for every 10M characters, to 10 s
(`backupDelayMs`); at once on `pagehide` and when main asks before a quit,
before it answers. Main writes each backup as it comes, and keeps the
newest in memory for a reloaded page. A buffer written, or its changes
undone or dropped, is discarded: its file goes. Closing the Workspace
(whose question names the buffers) drops its directory; a quit asks
nothing. The texts are never logged, and cross IPC only in the backups and
in `EditorStartWire.hotExit`. The first format (one JSON file per
Workspace) is read once at startup, written out as backups, and deleted
only when they all are.

On load (`page/hotExit.ts`) each kept buffer goes back into the session:
the buffer of its number when it is the same buffer, else the buffer of its
path, else a new one, and it is loaded whether a window shows it or not. A
second, different text kept of one file is a new untitled buffer's.
Nothing kept is dropped there; a kept buffer whose file is still being read
stays as it was kept, so a second restart meanwhile loses nothing. One
placed in another buffer than its own is sent as that buffer's, and its own
number discarded; one restored as it was kept is not sent again. A
file buffer is restored when its file is read, through the external-change
policy with its kept hash as its base:

- **The disk still at that hash**: the disk's text is the buffer's saved
  text, and the kept text is one undo step on it (`core/reload.ts`), so `u`
  gives the disk version back, unmodified. This is the undo history kept:
  Monaco's undo stack is internal and is not carried across a restart, so
  the steps before the restart are not there.
- **The disk has the kept text already** (a write that landed as the page
  went: `:w | restart`): it is saved, and nothing of it is kept any more.
- **Changed meanwhile**: the kept text, flagged as a conflict with its
  notice (`:w` is refused, `:w!` overwrites, `:e!` takes the disk's).
- **Deleted meanwhile**: the kept text, with the deleted notice; `:w`
  writes it back.

An untitled buffer is its empty text with the kept text one undo step on.
Windows start at the session's cursors; a kept buffer the session does not
have starts at its kept cursor.

`:restart` is a reload of the page: its step's `restartEditor`
effect, which the controller carries out last (`location.reload()`); the page
sends what it has not sent on `pagehide`, and main gives the reloaded page
the session and the kept buffers from memory, so nothing more is needed.

### Pages kept

An Editor region holds a Monaco editor per window and a model per buffer
in the window's document, so one per Workspace ever shown grew with every
Workspace looked at. It follows the rule every per-Workspace page follows
([window-and-pages.md](window-and-pages.md), "Pages of Workspaces not shown
recently"): the regions (still called pages in the code) live for the
Workspace on screen and those shown most recently, `LIVE_WORKSPACES` in
all, for each of them that has had one (`main/shell/livePages.ts`,
followed by `PagePublication.followPages`). Its Workspace's tree's pages stay
in the window while it does, its windows being panes of that tree: a page
that cannot be discarded keeps them.

An older page is discarded only once it has sent everything
(`EditorHost.retire`): main asks it to flush as before a quit, and it sends
its session (the file tree's open folders and scroll among it), every
modified buffer's backup and each window's view (Monaco's view state:
scroll, and the cursors the session also has) and says so
(`editorFlushed`). One running a command (`:!`, `:make`) or that does not
answer within 5 s is kept, the latter said in the log; one wanted again
meanwhile is kept. Its going is not its Workspace's: its modified buffers
are still the Workspace's (a close asks about them, hot exit keeps them),
its `--wait`s go on, and an open meanwhile is held for the page made again.

Shown again, the page is made again as `:restart` makes it: the session,
the kept buffers, and each window's view (`EditorStartWire.views`, taken by
the window that mounts first on the same buffer). What is not carried is
what a restart does not carry: each buffer's undo history before the
discard (its kept text is one undo step on the disk's, as above), whatever
else the page held only in memory and not in the session, and the language
servers' state, which they build again.

### Large files

The Editor opens large files as VS Code does:

- **Up to `MAX_FILE_BYTES`** (`main/editorHost/files.ts`):
  Monaco's own bound on whole-text work
  (`TextModel.LARGE_FILE_HEAP_OPERATION_THRESHOLD`, 256M characters, past
  which `getValue` throws), as the text crosses to the page as one string.
  A larger file is refused (`"name" larger than 256 MiB, not opened`);
  VS Code would open it after asking.
- **The picker's preview** is the same read, of at most 2 MB (`atMost`): a
  larger file is said to be large and none of it is sent.
- **Asked first** on another machine past `CONFIRM_REMOTE_BYTES` (VS
  Code's `getLargeFileConfirmationLimit` there), since the whole file
  crosses the link; a file on this machine is opened or refused, never
  asked about. Main's read says the file is large
  (`kind: "large"`) and the page asks in the quick pick, as VS Code's "Open
  Anyway"; "Don't Open" refuses it, read-only, and its window offers to
  open it still. Nothing is read until the answer, so the window behind the
  question is empty and does not say it is reading; keys wait meanwhile.
- **Monaco's large-file mode** (`largeFileOptimizations`): a model past
  `LARGE_FILE_SIZE_THRESHOLD` or `LARGE_FILE_LINE_COUNT_THRESHOLD` has no tokens
  (no syntax colours), no wrapping and no folding, decided when Monaco makes the
  model, so a file's model is made from its text when it is read. A reload (an
  external change, `:e!`) is the least edits, one undo step with cursors and
  marks kept, unless it crosses the large-file threshold either way while the
  buffer has its saved text (unmodified): then it is a new model, and `u` cannot
  go back across it. A modified buffer always takes the least edits, so its
  changes stay one `u` away. `:r` that takes a buffer past the threshold makes a
  new model too, modified until written; its undo starts there (the message says
  so). The status bar says 大きなファイル, its tooltip what is off; a fold
  command finds no fold (`E490`). Long lines are tokenized up to Monaco's
  `maxTokenizationLineLength` (20,000) and drawn up to its
  `stopRenderingLineAfter` (10,000), as they are by default.
- **Invisible characters** are marked in a text of up to `SCAN_MAX_LINES`
  (100,000; `monaco/invisibles.ts`); past it, while a setting asks for
  the marks, the same word of the status bar says they are off.
- **Wrapping**: by the DOM's measure (`"advanced"`) for a model of up to
  2,000 lines and 256 KB, by character count (`"simple"`, VS Code's
  default) past that (`wrappingFor`, `monaco/options.ts`). A reload or `:r`
  that takes a buffer past it (or back) switches its windows' wrapping
  first, so the new lines are not measured.
- **What a key costs**: the lines on screen, not the buffer. 'hlsearch',
  'incsearch' and 'inccommand' draw what is on screen and a window's height
  around it, a one-line pattern is searched a line at a time from the
  cursor ([Search](#search)), folds are computed once per text version, and
  a grapheme step looks at the characters around it. A hot exit backup is
  of the buffer that changed only, later the larger it is ([Hot
  exit](#hot-exit)). A write's check and an SSH poll hash the file on its
  machine.

**The bench** (`apps/desktop/test/editor/run-bench-large.sh`; `BENCH_FILES`
picks files, `BENCH_PROFILE=<file>:<step>` logs a step's heaviest
functions) times each step on the page in DevHub's Electron, from the call
to the frame after it, with main's own `EditorFiles` (locally and over a
fake ssh) and `EditorHotExit`. Measured on Linux with 4 cores, under a
virtual display:

| ms                                             | 1 MB |  50 MB | 1M short lines | 4 lines × 3 MB |
| ---------------------------------------------- | ---: | -----: | -------------: | -------------: |
| open (read, IPC, model, first paint)           |  352 |    730 |            191 |          1.4 s |
| `G`                                            |   22 |     15 |             20 |             21 |
| `gg`                                           |   34 |     26 |             28 |             46 |
| external change (reload)                       |  222 |  1.6 s |            478 |            468 |
| `/needle<CR>`, typed with 'incsearch'          |   26 |     20 |             15 |             25 |
| `n`                                            |   19 |     13 |             15 |             18 |
| `x`                                            |   18 |      8 |             13 |             86 |
| `x` with 'hlsearch' (its redraw)               |   12 |     18 |             13 |             88 |
| a key typed in insert mode                     |   15 |     16 |             16 |             79 |
| `zM`                                           |  116 |     32 |             32 |             45 |
| `zR`                                           |   42 |     32 |             33 |             71 |
| `zc`                                           |   35 |     32 |             31 |             71 |
| hot exit: the page's backup                    |    6 |     96 |             25 |             19 |
| `:%s/a/b/g`                                    |  482 | 14.9 s |          4.6 s |          5.2 s |
| `u` after it                                   |  250 | 10.5 s |          2.1 s |            910 |
| `:w` (hash check + write)                      |   49 |  1.1 s |            368 |            224 |
| open (read, IPC, model, first paint), over ssh |  344 |    861 |            301 |          1.5 s |
| `:w` (hash check + write), over ssh            |   71 |    469 |            141 |            165 |

A 10 MB file, on the same machine while it was busy with other work: 415 ms
to open and 22 ms a key typed, where the 1 MB file took 384 ms and 40 ms (it
is highlighted, folded and wrapped; the larger one is past Monaco's limit
for that).

What is long is Monaco's: `:%s` of a million matches and
its `u` are Monaco's edits and undo of a million ranges; on lines of
megabytes, each edit has Monaco wrap the line again (some 80 ms a key),
and an external change of 50 MB is read, hashed and diffed whole.

### Git: what changed

What git says of the Workspace's checkout is on what the Editor shows:

- **Beside the text**, a bar at each line that is not as git's index has it
  (added, changed), and a short one where lines were removed
  (`page/gitMarks.ts`). It is the text in the buffer that is compared,
  saved or not, once typing has rested 150 ms.
- **`]c` `[c`** go to the next and the previous change (a count; round at
  the buffer's ends), and **`do`** puts the one under each cursor back as
  the index has it; `:[range]diffget` those its lines touch. These are stock
  Neovim's keys and command for the changes of a diff. Nothing is written,
  to the file or to git: `u` takes a `do` back.
- **In the file tree** a name is in the colour of how git has the file, a
  folder by what most needs the person in it (a conflict first); the row's
  tooltip has the word, and a file a merge left in conflict says
  `マージが衝突` at its row's end. **A tab** has its focused page's.
- **The status bar** says `マージが衝突` of such a file. (`競合` is another
  thing: the buffer against the disk.) Its lines have no marks until it is
  settled: the index has no one text of it.

Where there is nothing to compare with, `]c` and `do` say why: a file git
does not follow, a file in a container, a large one, one that is not UTF-8
or is kept by Git LFS (its content is not in git), no repository, or git's
own refusal.

There is one reader of it, in main (`main/shell/checkoutChanges.ts`): one
`git status` a checkout, for the Sidebar's row and for every Editor that
shows the Workspace. For an Editor it runs only while a window drawn shows
a file or the tree, and the Workspace is the one on screen. It is read
again when something is known to have happened: a file an Editor saved or
saw change, a listing that changed, git writing its directory (a commit, a
`git add`), the person coming to the Workspace, and with the Sidebar's own
round. A burst is one read, reads of a checkout never overlap, and after
one git rests four times as long as it took, so a repository where
`git status` takes seconds is not one where it always runs. Past 20,000
changed files, or 4 MiB of them, it is said that there are too many, and
none is shown: part of a list would say of the rest that it is unchanged.
The index's text of a file is asked for only when the file differs from it.

### Finding files and text

Both run the `rg` DevHub carries, on the Workspace's machine
(`main/editorHost/search.ts`), hidden files in, and `.git`, `node_modules`,
`target`, `.mypy_cache` and `__pycache__` out.

- **The file picker** lists what `.gitignore` leaves out too: a file is
  opened by its name, `.env` as well. It stops at 100,000 files.
- **Live grep** leaves out what `.gitignore`, `.ignore` and `.rgignore` do,
  as `rg` and VS Code do. The picker's scope (`picker:scope`: `<D-i>`,
  `<M-i>` off the Mac) searches those too, for as long as that picker is
  open or resumed. Matches are shown as they are found, each at its place by
  path. It stops at 5,000 matches, the first found, and says so under the
  list; the result list of `picker:send` is the same search, under the same
  scope. A grep sent goes on to its list, whatever picker opens meanwhile.

## Encodings

The Editor reads and writes UTF-8, UTF-16 LE and BE, Shift_JIS (as
Windows writes it: CP932, with the NEC and IBM extensions, `①`, `㈱`,
`髙`) and EUC-JP: the one list is `model/textEncoding.ts`. A file's bytes
become text in main, with iconv-lite's codecs
(`main/editorHost/textEncoding.ts`), for every file — this Mac's, an SSH
host's, a container's: the bytes come over as they are, and one decoder
decides.

- **Which encoding** a file is read in, when nothing names one: a byte
  order mark (UTF-8, UTF-16 LE, UTF-16 BE) says it; else a file that is
  valid UTF-8 is UTF-8 (a file of ASCII alone is); else a file with a NUL
  is binary, and refused; else Shift_JIS and EUC-JP are each tried
  strictly, and the one that reads it without an invalid sequence is its
  encoding. A file that reads as both is opened in
  `editor.fallback_encoding` (`shift_jis` by default), and the page's
  notice says so, with a button to open it in the other. A file that reads
  as neither is refused (`UTF-8 でも Shift_JIS でも EUC-JP でもないため開きません`):
  never opened with replacement characters.
- **`editor.encoding`** is the buffer's encoding, a fact of it
  (`buffer` scope, as `editor.end_of_line`): the file's as it was read,
  shown in the status line. `:set editor.encoding shift_jis` changes what
  the next `:w` writes it in (a legacy encoding has no BOM: `editor.bom`
  goes off), and the buffer is modified until it is written, so `:up`, a
  quit and hot exit treat it as a change. Saving in another encoding is
  this and `:w`: there is no second command for it.
- **`:reopen[!] {encoding}`** reads the file again in `{encoding}`
  (completed from the list): for a file the guess got wrong. A modified
  buffer only with `!` (E37), its changes one `u` away as after `:e!`; a
  file that is not valid in it is refused, and the buffer stays as it was.
  Vim's `++enc=` is not taken (E474).
- **Writing** is in the buffer's encoding, its BOM put back for a Unicode
  one. A character the encoding does not have (an emoji, `¬` in
  Shift_JIS) refuses the write, with the character, its code point, line
  and column in the notice: the file is never written with a `?` for it.
  In Shift_JIS a character with two codes in CP932 (the NEC and IBM
  extensions' duplicates) is written with the one Windows writes, which
  may not be the code the file had.
- **Following a file** on disk: a change is read in the encoding the
  page's last read asked for (found, or the one `:reopen` named), or, once
  DevHub has written it, in the encoding it was written in.
- **Hot exit** keeps the buffer's encoding with its BOM; a backup an
  older DevHub kept (versions 1 to 3) was UTF-8, and comes back as UTF-8.

Known edges: the Editor's search (`rg`) matches the bytes of UTF-8 files
alone; an extension's reads of a file through DevHub
(`main/extensions/services.ts`) are UTF-8.

## Settings

The Editor's settings are declared once, in `model/editorSettings.ts`:
each has a key (`editor.tab_width`), a schema in the one schema language
(`model/schema.ts`, [`keybindings.md`](keybindings.md) "Schemas"), a
default (Neovim's, but `editor.line_numbers`, on as in VS Code, and `editor.completion.preselect`, off: Neovim's `'completeopt'` has no
`noselect`, so its menu opens on its first item and `<CR>` takes it, but
an item nobody chose is never typed; the command line has no preselection
at all, as its selected item is the line's text, `keybindings.md` "Where
it is typed"), a
description, and the **scopes** it admits: `global`; `language` and
`buffer` for those that can differ per buffer (one that admits `buffer`
admits `language`: a buffer of Go and one of Markdown differ as two
buffers do); `window` for those that differ per window. A fact of the
file (its language, line ending, BOM, final line end) admits `buffer`
alone: its buffer value starts as the file's. Everything else is derived
from that table: the option entries the engine reads
(`core/options/*.ts`, `defineOption({ setting })`), the `[editor]` and
`[language.<id>.editor]` keys `settings.toml` takes (`model/configTables/editor.ts`,
the `/devhub-config` reference), the signatures of `:set` and its kind
(`model/settingCommands.ts`), and the Settings window's controls. An
extension's settings are declarations of the same kind
([`extensions.md`](extensions.md) "Settings"), keyed
`<extension>.<setting>`: the same scopes, resolver, commands, completion
and files.

**One resolver** (`OptionStore.resolve`): a setting's value in a buffer
and window is the **narrowest scope holding a value** — the buffer's,
the window's, the buffer's language's, the global one — and, within a
scope the files hold (language, global), this run's value over the
file's; else the declared default:

1. `buffer` (`:setbuffer`);
2. `window` (`:setwindow`);
3. the buffer's language, set for this run (`:setlanguage`);
4. the buffer's language, in its file (`[language.go.editor]`);
5. global, set for this run (`:setglobal`);
6. global, in its file (`[editor]`);
7. the default.

So a language's value goes before every global one, as Vim's local value
goes before its global one and VS Code's `"[go]": {…}` before the plain
key: `:setglobal editor.tab_width 3` leaves Go's buffers at the `8` of
`[language.go.editor]`. A buffer's language is `editor.language`; when it
changes (`:set editor.language`, a file renamed), every value looked up
by it follows at once. The run's values (global and per language) are
main's, the same in every Editor page: a page that sets one shows it at
once and asks main, and should main refuse it, it is taken back and the
reason said (`OptionStore`, `EditorSettingsWire.runRevision`). The file's are `settings.toml`'s
(an extension's, the settings tree's, [`extensions.md`](extensions.md)
"Settings").
`:set key` says the value in effect and where it comes from.

| Command                                              | Sets                                                                                                                                                                                |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `:set key value`                                     | at the narrowest scope the setting admits, and says which (`editor.wrap = false（このペーン）`)                                                                                     |
| `:setglobal key value`                               | the run-time global value, in every page until DevHub quits                                                                                                                         |
| `:setlanguage key value` (`:setla`)                  | the run-time value for the current buffer's language, in every page until DevHub quits (a setting that admits the language scope)                                                   |
| `:setwindow key value`, `:setbuffer key value`       | this window's, this buffer's                                                                                                                                                        |
| `:set key`                                           | shows the value in effect and its source (`this buffer`, `this window`, `go, set for this run`, `go, settings.toml`, `set for this run`, `settings.toml`, `the default`)            |
| `:set`                                               | lists the settings not at their default                                                                                                                                             |
| `… key --unset`                                      | drops the value at that scope, so a wider one shows through                                                                                                                         |
| `:set --persist key value`, `:setglobal --persist …` | writes `[editor]` in `settings.toml` (global settings only), the same write a Settings save makes, comments kept (`model/tomlDocument.ts`); `--persist key --unset` removes the key |
| `:setlanguage key value --persist`                   | writes the language's section, `[language.<id>.editor]` (an extension's: `[language.<id>.<name>]` in `editor-settings.toml`), the same way                                          |

The values are read by the command line's grammar ([`keybindings.md`](keybindings.md)
"The command line"): `:set editor.tab_width 2`, `:set editor.which_wrap [,]`
(the setting's type says how its value is written: a string as it is or
quoted, a list or an object as JSON). `|` ends a `:set`, as in Vim. A key
no setting has, a value its schema refuses
(`settingRefusal` in `model/settingLayers.ts`, for every page and for main), and a scope it does not admit
are each said and change nothing.

Buffer and window values survive the Editor page being made again (a
reload, `:restart`): the page hands them to main with its window views
when it is flushed (`editorFlushed`), and gets them back at start
(`EditorStartWire.settings`). The run-time and file layers are main's
(`main/shell/editorSettings.ts`), published to every
page (`onEditorSettings`).

The window settings (`core/options/window.ts`) have a value per window, by
the session's window id (`createEngine({ window })`), copied to a split
(`OptionStore.copyWindow` at `openWindow { from }`). The page gives each
window's Monaco editor its values after every command (`monaco/options.ts`
`windowOptions`): `editor.wrap` is `wordWrap`, `editor.line_numbers` /
`editor.relative_line_numbers` are `lineNumbers` (`on`, `relative`:
Monaco's relative mode shows the cursor line's own number, as Vim's
`nu rnu` does; with `rnu` alone Vim shows 0 there),
`editor.show_whitespace` is `renderWhitespace: all` (without it VS Code's
`selection`), `editor.cursor_line` is `renderLineHighlight: line`, and
`editor.scroll_off` is `cursorSurroundingLines` (style `all`, so every
reveal of the cursor keeps it). `editor.scroll_animation` (DevHub's:
whether scrolls animate, [The view: Monaco](#the-view-monaco)) is given
to every editor as `smoothScrolling`, and `editor.mark_invisibles`
([Invisible characters](#invisible-characters)) likewise. There is no
`signcolumn` setting: the sign column is there while a window has a
diagnostic sign (Neovim's `auto`; `editor.diagnostics.signs`,
[`language-servers.md`](language-servers.md)). Monaco's own closing of
brackets and quotes is off, as in Vim, and no setting turns it on.

`editor.tab_width`, `editor.indent_width` and `editor.insert_spaces` are
the model's own indent options (`core/options/indent.ts`, `backing`): the
store writes the value in effect to each buffer's model
(`OptionStore.attach`).

The facts: `editor.line_ending` (`unix` / `dos`, the buffer's line ends)
and `editor.bom` (the file's BOM as it was read, which the page provides)
are shown and never set: the file is written back with the line ends and
BOM it was read with. `editor.encoding` and `editor.end_of_line` are bound
to how the file was read, and setting them changes how it is written, as
Vim's `fileencoding` and `eol` ([Encodings](#encodings); "The final
line end", above); `editor.fix_end_of_line` (on) writes the
last line ended whatever it says. `editor.language`
(`core/options/filetype.ts`) is the text model's language id (`rust`,
`plaintext`): the page binds it to the model (`OptionStore.bind`,
`monaco/languageConfig.ts`), so `:set editor.language` reads the model's
and `:set editor.language rust` calls `setModelLanguage`. A file starts
with the language its name says. An alias names its language (`sh` is
`shell`), an empty value is plain text, and a name Monaco does not know is
refused with E474 (Monaco itself would quietly take plain text). A reload
of the file keeps it. Its facts (the comment strings) are
`CommandContext.language` ([`language-servers.md`](language-servers.md)
"Language facts").

`[editor]` in `settings.toml` takes every setting that admits the global
scope, by the key without `editor.` (`tab_width = 2`,
`ignore_case = true`), each checked against its schema when the file is
read (`invalid_type`, `unknown_key`, as any key). One of them
written in `editor-settings.toml` is left out and said: it is written here.

**A language's values** are a top-level `[language.<id>]` table holding
the file's own shape: a setting's key is its TOML path from the file's
root, and for a language it is prefixed `language.<id>.` (the language id
is `editor.language`'s: `go`, `markdown`, `gitcommit`). So
`settings.toml` says

```toml
[editor]
text_width = 100

[language.gitcommit.editor]
text_width = 72

[language.go.editor]
insert_spaces = false
tab_width = 8
```

and an extension's settings say the same in the settings tree
(`editor-settings.toml`): `[copilot] enabled = false` and
`[language.typescript.copilot] enabled = true`. Only the settings that
admit the language scope are taken there; any other key is `unknown_key`
(in the settings tree, said and left out). The Settings window edits a
language's section (Settings ▸ エディタ, a group per language, and
"言語ごとの設定" to add one) and writes it as `:setlanguage --persist`
does. VS Code's `"[go]": {…}` overrides in `.vscode/settings.json` stay
unread: one notation, DevHub's. A setting of a
namespace is a key of its table: `editor.completion.auto` is
`[editor.completion] auto = true`, or `completion.auto = true` under
`[editor]` (the same TOML). A value a page refuses all the same is said as
an error notification.

**Each fact is one typed key.** A setting's value is never a small
language in a string (Vim's comma flags, `key:value` lists): what Vim
writes as `'completeopt'` flags or Neovim as `vim.diagnostic.config`'s
table is a namespace of booleans and enumerations, so `:set` completes
and checks each value from its type. What each takes and its default are its
declaration (`EDITOR_SETTINGS`, `model/editorSettings.ts`):

| Key                               | Neovim's                                    |
| --------------------------------- | ------------------------------------------- |
| `editor.completion.auto`          | `'autocomplete'`                            |
| `editor.completion.preselect`     | `'completeopt'` without `noselect` (`true`) |
| `editor.completion.documentation` | `'completeopt'` `popup`                     |
| `editor.diagnostics.underline`    | `vim.diagnostic.config` `underline`         |
| `editor.diagnostics.signs`        | `signs`                                     |
| `editor.diagnostics.virtual_text` | `virtual_text` (`{ current_line = true }`)  |

Each admits `global` and `buffer`. Two settings keep a string with Vim's
own syntax: `editor.number_formats` (`bin,hex`) and `editor.which_wrap`
(`b,s`). They are a set of Vim's flags, not facts with names of their own,
and a set would need a list value, which the settings' layers (the file,
the run, a buffer's, a window's) do not carry; `editor.quote_escape` is a
set of characters, a genuine string.

**A generated `settings.toml`.** A `settings.toml` need not be
hand-edited: a program may write it from another file. A `:set --persist`
writes the generated file, as a Settings save does, and not what it is
generated from, so the value is lost the next time it is generated unless it
is written there too.

### From Vim's option names

The Vim option forms (`:set ts=4`, `noic`, `ic?`, `ts&`, `+=`, `:setlocal`)
are not taken, and an option has no alias. Each option's setting:

| Vim option (short)        | Setting                                                                                 | Scopes                          |
| ------------------------- | --------------------------------------------------------------------------------------- | ------------------------------- |
| `tabstop` (`ts`)          | `editor.tab_width`                                                                      | global, language, buffer        |
| `shiftwidth` (`sw`)       | `editor.indent_width`                                                                   | global, language, buffer        |
| `expandtab` (`et`)        | `editor.insert_spaces`                                                                  | global, language, buffer        |
| `textwidth` (`tw`)        | `editor.text_width`                                                                     | global, language, buffer        |
| `nrformats` (`nf`)        | `editor.number_formats`                                                                 | global, language, buffer        |
| `quoteescape` (`qe`)      | `editor.quote_escape`                                                                   | global, language, buffer        |
| `fixendofline` (`fixeol`) | `editor.fix_end_of_line`                                                                | global, language, buffer        |
| `endofline` (`eol`)       | `editor.end_of_line`                                                                    | buffer (the file's)             |
| `filetype` (`ft`)         | `editor.language`                                                                       | buffer (the file's)             |
| `fileformat` (`ff`)       | `editor.line_ending`                                                                    | buffer (the file's, shown only) |
| `bomb`                    | `editor.bom`                                                                            | buffer (the file's, shown only) |
| `fileencoding` (`fenc`)   | `editor.encoding`                                                                       | buffer (the file's)             |
| `fileencodings` (`fencs`) | `editor.fallback_encoding` (the tie between Shift_JIS and EUC-JP only)                  | global                          |
| `wrap`                    | `editor.wrap`                                                                           | global, window                  |
| `number` (`nu`)           | `editor.line_numbers`                                                                   | global, window                  |
| `relativenumber` (`rnu`)  | `editor.relative_line_numbers`                                                          | global, window                  |
| `list`                    | `editor.show_whitespace`                                                                | global, window                  |
| `cursorline` (`cul`)      | `editor.cursor_line`                                                                    | global, window                  |
| `scrolloff` (`so`)        | `editor.scroll_off`                                                                     | global, window                  |
| `invisibles`              | `editor.mark_invisibles`                                                                | global                          |
| `scrollanimation`         | `editor.scroll_animation`                                                               | global                          |
| `ignorecase` (`ic`)       | `editor.ignore_case`                                                                    | global                          |
| `smartcase` (`scs`)       | `editor.smart_case`                                                                     | global                          |
| `wrapscan` (`ws`)         | `editor.wrap_scan`                                                                      | global                          |
| `hlsearch` (`hls`)        | `editor.highlight_search`                                                               | global                          |
| `incsearch` (`is`)        | `editor.incremental_search`                                                             | global                          |
| `inccommand` (`icm`)      | `editor.incremental_command`                                                            | global                          |
| `whichwrap` (`ww`)        | `editor.which_wrap`                                                                     | global                          |
| `startofline` (`sol`)     | `editor.start_of_line`                                                                  | global                          |
| `tildeop` (`top`)         | `editor.tilde_operator`                                                                 | global                          |
| `joinspaces` (`js`)       | `editor.join_spaces`                                                                    | global                          |
| `formatoptions` (`fo`)    | one per flag, below                                                                     | global, language, buffer        |
| `autocomplete` (`ac`)     | `editor.completion.auto`                                                                | global, language, buffer        |
| `completeopt` (`cot`)     | `editor.completion.preselect` (`noselect`), `editor.completion.documentation` (`popup`) | global, language, buffer        |
| `vim.diagnostic.config`   | `editor.diagnostics.underline`, `.signs`, `.virtual_text`                               | global, language, buffer        |

So `:set ts=2` is `:set editor.tab_width 2`, and `:set noic` is
`:set editor.ignore_case false`.

### Formatting and joining

Vim's `'formatoptions'` is a string of flags; here each behaviour is a
setting of its own (`model/editorSettings.ts`), global and per buffer, so
`:set` completes it and `:setbuffer` sets it for one file. There is no
`formatoptions` string and no alias. The defaults are Neovim's `tcqj`
(`:help fo-table`); a flag DevHub has no behaviour for is listed with why.

| Vim flag  | Setting                                     | What it does                                                                                                    |
| --------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `t`       | `editor.auto_wrap_text`                     | typing past `editor.text_width` breaks the line                                                                 |
| `c`       | `editor.auto_wrap_comments`                 | the same in a line comment, the new line starting with the leader                                               |
| `r`       | `editor.comment_leader_on_enter`            | `<CR>` in a line comment starts the new line with the leader                                                    |
| `o`       | `editor.comment_leader_on_open`             | `o` and `O` on a line comment start the new line with the leader                                                |
| `q`       | `editor.format_comments`                    | `gq` `gw` know the leader (off: it is text)                                                                     |
| `j`       | `editor.join_removes_comment_leader`        | `J` `gJ` `:join` drop the leader of a comment joined to a line ending in one                                    |
| `n`       | `editor.format_numbered_lists`              | a list item (`1.` `2)`, Vim's default `'formatlistpat'`) starts a paragraph; its lines line up after the number |
| `2`       | `editor.format_second_line_indent`          | `gq` gives a paragraph the second line's indent                                                                 |
| `w`       | `editor.trailing_blank_continues_paragraph` | a line ending in a blank continues its paragraph; broken lines keep the blank                                   |
| `l`       | `editor.auto_wrap_long_lines`               | off: the line an insert started on is not wrapped when it was too long already                                  |
| `m`       | `editor.break_at_multibyte`                 | a line may break before or after a character above U+00FF, keeping the kinsoku rules                            |
| `]`       | `editor.hang_punctuation`                   | off: no closing punctuation (`。` `、`) hangs past the width                                                    |
| `1`       | `editor.break_after_one_letter_word`        | off: a line does not end in a one-letter word                                                                   |
| `p`       | `editor.break_after_single_spaced_period`   | off: no break at a single space after `.`                                                                       |
| `M` / `B` | `editor.join_space_at_multibyte`            | `unless_both` (`B`): no space between two multibyte characters; `unless_either` (`M`): none beside one          |
| `a`       | —                                           | not implemented: re-formatting the paragraph on every change in insert mode                                     |
| `v` `b`   | —                                           | not applicable: Vi-compatible wrapping (only at blanks typed in this insert); DevHub has no Vi mode             |
| `/`       | —                                           | not applicable: it limits the continuation of a `//` after code, which Vim does only with `'cindent'`           |

`M` and `B` are one setting because they answer one question (is there a
space where joined lines meet at a multibyte character?) and `M` overrules
`B` in Vim. `]`, `1`, `p` and `l` are named for what they allow, so their
defaults are `true`.

**One set of rules** (`core/textFormat.ts`), used by every command:

- _The comment leader of a line_ (`leaderAt`): the language's line comment
  (`CommandContext.language`, from Monaco's language configuration, the one
  source of comment syntax, `gc`'s too), repeated or followed by `!`
  (`///`, `//!`, `---`), at the line's start, with the blanks after it.
  A language with no line comment takes Vim's default line leaders (`//`,
  `#`, `%`). Block comments' middle (`*`) is Monaco's own `onEnterRules`
  (TypeScript's `/**`), whatever `editor.comment_leader_on_enter` says. A
  line "ends in a comment" (for `j`) when a token starts it or follows a
  blank (`int i;   // the index`).
- _What goes between joined pieces_ (`joinStep`): Neovim's `do_join`, with
  `editor.join_spaces`, the multibyte setting (`B` also takes no space
  between ASCII and CJK punctuation, Neovim's `utf_eat_space`) and the
  leader dropped. A character is a grapheme: a surrogate pair and a base
  with its combining marks (`が` as `か` + U+3099) are one, measured by
  its base. `gq` joins a paragraph through it too, so Japanese lines join
  without spaces under `unless_either`.
- _Where a line breaks_ (`findBreak`, `wrapLine`): Neovim's
  `internal_format`, scanning back from the character typed (for `gq`, the
  line's last): the rightmost break with at most `editor.text_width` cells
  before it (CJK is two cells), else the leftmost there is; never inside
  the leader. With `editor.break_at_multibyte` a break may fall between
  two characters where Neovim's line-break prohibitions allow
  (`utf_allow_break`: not before `、 。 」 ） ！ ？ …`, not after `「 （ 【`,
  not inside `——` or `……`), and with `editor.hang_punctuation` one such
  punctuation may stay past the width (typed, it waits for the next
  character). Only the first `width` cells of a line are looked at unless
  nothing breaks there, so a line of megabytes is broken in linear time.

Typing wraps in insert mode (`insert/wrap.ts`): a character or an IME
commit past the width, `editor.text_width` not 0. A dash or a bullet
(`- `, `• `: Neovim's default `'comments'`) starts a list item, never joined
to the one before, its lines lined up with its text. `gq` formats to 79 when
it is 0, as Vim. Each runs inside the key's own command, so `.` repeats
it and one undo takes it with the insert. A language server's range
formatter takes `gq` when there is one (`gw` never).

### Invisible characters

Characters that cannot be seen, or are taken for another, are marked, as Vim's
`'list'` (`nbsp`) and VS Code's `unicodeHighlight.invisibleCharacters` do
(`monaco/invisibles.ts`: a pure `scanLine`, and the decorations of the model,
refreshed once per burst of edits; none past 100 000 lines). Monaco's own
highlighter is not loaded, and its tables would not do (NBSP is "invisible"
there only in some locales), so `editorOptions` also turns its
`unicodeHighlight` off (`invisibleCharacters`, `ambiguousCharacters`,
`nonBasicASCII`) should it ever be.

| Characters                                                                                                                                                                         | Mark                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| NBSP U+00A0                                                                                                                                                                        | the space's width kept, a warning-colour background and underline (the strongest) |
| U+2000-U+200A, U+202F, U+205F                                                                                                                                                      | the same, fainter                                                                 |
| Drawn as nothing (`isNotDrawn`, `model/unseenCharacters.ts`): joiners, direction marks, blank letters, tag characters; not the flags of England, Scotland and Wales made with tags | a small box with the code point, `200B`, in place                                 |
| DEL and the C1 controls (U+007F, U+0080-U+009F)                                                                                                                                    | the same box                                                                      |
| C0 controls                                                                                                                                                                        | Monaco's `renderControlCharacters` (their pictures, `␛`)                          |
| Trailing whitespace, tabs, spaces                                                                                                                                                  | `'list'` (Monaco's `renderWhitespace: all`)                                       |

The set is the global setting `editor.mark_invisibles` (DevHub's; default
**on**; `[editor] mark_invisibles = false` or
`:set editor.mark_invisibles false` turns it off).
Vim marks `nbsp` only under `'list'`, with a `'listchars'` character; DevHub
has no `'listchars'` (the marks keep the text's own characters, so a copy
still yields the real ones), and `'list'` is a superset: with it, all whitespace
is drawn too.

**U+3000 (the ideographic space) is not marked by default.** It is how
Japanese prose is indented and spaced, so flagging it would colour every
paragraph. Only under `'list'` it is drawn, as a faint hairline box, and
never as a warning. Likewise **ambiguous-character highlighting is off**:
Monaco's check flags full-width punctuation and the long vowel mark `ー`
in ordinary Japanese. A real NBSP in Japanese text is still marked.

## Markdown preview

The Editor draws a Markdown buffer beside itself, as VS Code's "Open
Preview to the Side" does. It is DevHub's own UI, not an extension's: it
is drawn by the renderer the conversation, the hovers and the extension
pages' `markdown` already use (`MarkdownDocument`), so it is a component
DevHub draws in UI it manages (`decisions/editor-extensions.md`, the
records on what blends into DevHub's UI and on Markdown), and no
extension carries a renderer of its own for it.

- **The command.** `toggle_markdown_preview` ("Toggle the Editor's
  Markdown preview"): in the command line (`Cmd+Q :`), with no key
  shipped; a person binds one in `[[keybindings]]` (`keys = "<D-q>m"`,
  `command = "toggle_markdown_preview"`, `keybindings.md`). It acts on the Workspace in view: its
  Editor is shown with the keys (as `show_editor`), and the page
  (`onEditorToggleMarkdownPreview`) opens the preview right of the
  current window, which keeps the keys, or closes the preview window. The current window must show Markdown to open it, else
  it says so and nothing opens.
- **An HTML file is not previewed here**: `open_in_builtin_browser` and
  `open_in_system_browser` (the command line, no key shipped) send the Editor's
  current file, when it is `.html` / `.htm` on this Mac, to the
  Workspace's built-in browser or the system browser
  (`onEditorOpenInBrowser`, the page answering with
  `openEditorFileInBrowser`; `docs/browser.md`, "A local HTML file"). The
  file on disk is what is shown, not unsaved changes. Another buffer says
  `HTML ファイルではありません: …`; a Workspace on another machine is
  refused by main, said as a notice.
- **The page.** A preview is a pane **bound** to the Editor window it was
  opened from, right of it (`decisions/layout.md`, bound panes;
  `session/preview.ts`: `togglePreview`, `BufferEntry.previewOf`). It is a
  read-only `preview` buffer, named `Markdown プレビュー`, shown in an
  Editor window made with `pane split --bound`: the two close together
  (`:q`, `<D-q>x` on either), move, swap and rotate as one, the share
  between them resizes, and their seam carries the link mark. It belongs
  to no buffer and does not end with one. It is kept by the session and
  restored with it. Until its first drawing is made it shows the wait, never
  the source as text (`Markdown.tsx`, `until`); a later one replaces the
  drawing that stands. Its Monaco draws nothing; the drawing is laid over it
  in the window's element (`page/markdownPreview/PreviewWindows.tsx`). In
  it `j k <C-d> <C-u> <C-f> <C-b> gg G`, the arrows, `<PageDown>` and `<PageUp>`
  scroll the drawing (off the Mac, `<C-f>` finds instead). `find_in_page`
  opens the find bar over it (`keybindings.md`, "Find in a page", in the
  place `preview`), its first match the first from what is on view, and so
  does the Editor's own search, whatever keys the person has for `/` and
  `?`. Every other key is the engine's.
- **What it draws** (`page/markdownPreview/preview.ts`): the buffer its
  bound window shows, while that buffer's language is `markdown` (a `.md`
  file, or any buffer after `:set editor.language markdown`), following the window to
  another Markdown buffer; on a buffer it cannot draw it keeps the last
  one; with none yet, a line saying there is nothing to draw. The toggle
  in the preview's own window, or in its bound window, takes the preview
  away alone (`pane close --alone`): the Editor window stays, an ordinary
  pane again. Closing either pane any other way closes both. It draws the
  buffer's text, saved or not, again 150 ms after the text stops changing,
  and puts the block the cursor's line is in a third of the way down its
  window whenever that line changes or the text is drawn again.
- **What it may do.** Raw HTML is not drawn, a link's unknown scheme
  (`javascript:`) is emptied, and the page's CSP runs no script but its
  own, so nothing in a document runs. A link out opens as a link clicked
  in this Workspace's Editor (`openEditorLink`, main's link routing for
  the Workspace). A relative link or picture is looked for in the file's
  folder on the Workspace's machine (`resolveEditorPaths`), a file opens in
  the Editor window last used (`openOutside`; the preview itself is never
  replaced), a picture is read from there
  (`readEditorEmbed`, the conversation's embed reader and its limits) and
  drawn again when it changes. Pictures from the web are fetched once
  the person asks, as in a conversation (`docs/agent-gui.md`, "A picture
  from the web").
- **Limits.** A container file's relative pictures and links are not
  looked for (they are not on the machine). A `#heading` link is not
  followed within the drawing. A `devhub:` link is drawn as not found:
  the Editor region does not hold the places a chip resolves. The scroll
  follows the cursor only one way: scrolling the drawing does not move the
  cursor. A right-click offers no menu (the page has none).
