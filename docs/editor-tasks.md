# Editor: the ordered task list

This list goes with [`editor.md`](editor.md), which is the design. Each task
is small enough for one agent. A task names:

- its **scope**;
- its **files**, which are new files wherever possible;
- the **interfaces** it may use, which are frozen once the task that owns
  them is merged;
- its **tests**, which are vitest unless they say Electron;
- its **dependencies**.

**FOUNDATION** tasks are core work. They build the core state, the grammar,
the adapter and the page, and they freeze the interfaces. **FEATURE**
tasks are registry feature files. Each one adds files under a registry folder and edits no
shared index (`import.meta.glob`, `editor.md` "The code"). So the tasks
within one wave run in parallel without merge conflicts.

Every FEATURE task's tests use `editor/core/testing/`. The cursor notation is
`|` for each cursor, with the primary marked `‖`, and `[…]` for a visual
selection. A case reads `vim("he|llo").keys("dw").is("he|")`. Where
devhubVim had a test, the task says **port**. The file is the one in
`git show e9f5c8d6^:patches/vscode-overlay/src/vs/workbench/contrib/devhubVim/test/common/<file>`
(`vimEngine.test.ts` with 3,663 lines, `vimText.test.ts`,
`vimBuffers.test.ts`, `vimTabPages.test.ts`, `vimCmdline.test.ts`,
`vimExFile.test.ts`), with the case translated into the notation and a
multi-cursor variant added. Every feature task adds **at least one
N-cursor case** for the rules in `editor.md` "Multiple cursors".

Rules that every task follows:

- Read `CLAUDE.md` and `CONTRIBUTING.md`.
- Iterate with `scripts/test-local.sh --no-provision vitest`. Electron tests
  run under `pty`.
- Never launch a DevHub with the inherited environment (`CLAUDE.md`).
- Each task updates `docs/editor.md` when it changes behaviour that the
  document states.

## Foundation

The foundation runs in this order. F1 → F2 → F3 → F4 → F5 → F6 is one chain.
F0 and F8 can start at once, beside it. F7 needs F1, F2 and F3. F9 needs F0,
F7 and F8. F10, F11 and F12 (after F10) come last.

### F0 — Monaco in the build, page skeleton, Electron harness

- **Scope**: add `monaco-editor@0.58.0` to `apps/desktop`. Add `editor.html`
  with the CSP of `editor.md` and a `vite.config.ts` input `editor`. Add
  `src/editor/page/main.tsx`, which creates one Monaco editor on a constant
  text with every option of `editor.md` "Keys" and the `?worker` worker.
  Add the `.ttf`/worker content types if any are missing in
  `shellPageProtocol.ts`. Add `test/editor/run-under-electron.sh` and
  `editor-under-electron.mjs`, modelled on `test/browser/`, in `test:pty`.
- **Files**: `apps/desktop/package.json`, `vite.config.ts`, `editor.html`,
  `src/editor/page/main.tsx`, `src/editor/monaco/load.ts` (the one module
  that imports `monaco-editor`: the API, the worker, the grammars, and any
  feature a later task needs), `src/editor/monaco/options.ts` (the creation
  options and `inputEditable`, the IME switch), `test/editor/*`,
  `scripts/test-local.sh`.
- **Tests (Electron)**: reproduce the spike (`editor.md` "Spike"). The
  worker starts. There are no CSP violations. The input is
  `textarea.inputarea`. The textarea is readonly in normal mode. Normal-mode
  keys change nothing: `x d <BS> <CR> <Tab> <Del> Cmd+F F1 Cmd+A Cmd+Z
Cmd+D`. No find widget or quick input opens. In insert mode typing works
  **by the design's path**: the keydown is `preventDefault`ed and the page
  calls `editor.trigger("keyboard", "type", { text })`. It types at every
  cursor of three, with Monaco's auto-indent after `<CR>`.
- **Depends**: none.

### F1 — Core types, text, the buffer slice and the string buffer

- **Scope**: write `types.ts` (Pos, Range, TextEdit, Cursor, CursorSet,
  Mode, Key, RegisterValue, BufferId) and `buffer.ts`. `TextBuffer` is the
  `ITextModel` slice of `editor.md` "Text and positions", and is frozen here.
  Write `stringBuffer.ts` with `ITextModel` semantics (pushEditOperations
  batches, version and alternative version ids, undo groups that restore
  cursors) and the `ContentChange` event. Write `text.ts`: graphemes, and
  word classes by script, ported from devhubVim's `common/vimText.ts`.
  Write `testing/notation.ts`, `testing/vim.ts` (the harness, wired to
  the engine in F3), and `purity.test.ts`.
- **Files**: `src/editor/core/{types,buffer,stringBuffer,text}.ts`,
  `core/testing/*`, `core/purity.test.ts`, and
  `core/bufferContract.suite.ts`, a contract suite that F7 runs against
  `MonacoBuffer`. The suite imports no test framework (each case is a name
  and a function that throws), so vitest and an Electron page can both run
  it.
- **As built**: `TextBuffer` takes and returns `CursorPlaces` (`types.ts`:
  head and anchor in normal form, and the primary), not `CursorSet`: a
  buffer keeps no curswant. `buffer.ts` states the contract, including what
  was measured against a real `ITextModel` (`editor.md` "Text and
  positions"). `testing/vim.ts` builds the state and compares it as
  notation; its `keys` throws until F3 wires the engine.
- **Tests**: run the contract suite on the string buffer. Port
  `vimText.test.ts`. Purity: an import of `monaco-editor`, `react`,
  `electron`, `node:*`, `document` or `window` under `core/` or `session/`
  fails.
- **Depends**: none.

### F2 — The cursor set

- **Scope**: write `cursors.ts`: normalise (sort, merge equal heads and
  overlapping visual ranges, keep the primary), clamp (the caret rule), and
  `mapThroughEdits` for cursors, marks and jumps. Write `forEachCursor`, the
  per-cursor runner. A failure at one cursor leaves that cursor; the result
  says whether it failed at all of them.
- **Files**: `core/cursors.ts`, `core/cursors.test.ts`.
- **Interfaces**: F1.
- **Tests**: merging; the primary surviving a merge; the caret rule on an
  empty line, at the end of a line, on emoji and combining marks; mapping
  through inserts and deletes before, inside and after a cursor.
- **As built** (`editor.md` "Cursors"): `normalise(set, mode)` and
  `clamp(lines, set, mode)` take the mode (visual line mode merges by line;
  visual mode allows the line end; outside visual mode `clamp` drops the
  selection). `mapPos(p, edits, gravity)` returns `{ pos, deleted }`;
  `mapThroughEdits(set, edits, gravity)` does not normalise. `rangesAfter`
  (where each edit's text is after a batch) is shared with
  `stringBuffer.ts`. `forEachCursor(set, run)` gives
  `{ results, failedEverywhere }`, `moveCursors(set, move)` the moved set; a
  throw is never caught.
- **Depends**: F1.

### F3 — Keys, the pending-key parser, the mode machine, the engine loop

- **Scope**: write `keys.ts`, the Vim notation, shared with or moved from
  `shell/neovim/keys.ts` so that both pages agree. Write `parser.ts`, the
  reducer for register, the two counts in either order, operator, forced
  motion, `i`/`a`, character argument and IME commit as character argument.
  Write `modes.ts`, and `engine.ts` with `handleKey`, `handleCommit`,
  `handleViewCursors` and `<Esc>`'s order (pending, then visual, then extra
  cursors). A command that throws leaves the engine in normal mode with
  nothing pending and the change closed.
- **Files**: `core/{keys,parser,modes,engine}.ts`, with tests.
- **Interfaces**: F1, F2.
- **Tests**: port the "modes stay consistent" suite of `vimEngine.test.ts`:
  Esc from any state, Esc pressed many times, a throw half way, a throwing
  host during Esc. Parser tables: `"a3dd`, `3"add`, `2d3w`, `dvj`, `d2i(`,
  and an unknown key cancelling.
- **Depends**: F2.
- **As built**: `keys.ts` is the canonical notation (`editor.md` "Keys and
  the pending-key parser"); the event-to-`Key` code stays F7's
  (`monaco/keys.ts`), and the Neovim page imports the key names from it.
  `parser.ts` reduces over a `Keymap` interface (F4 builds it from the
  registries; `testing/tableKeymap.ts` builds one from tables for the
  parser's and the loop's own tests), with bindings for motions, text
  objects, operators, the doubled operator, actions, insert-mode entries
  and aliases, character arguments after a target (`ys{motion}{char}`) and
  command lines (`:`, `/`). `engine.ts` runs a resolved `Command` through an
  `Executor` over `EngineCore` (F4's `execute.ts` is the registries').
  `view.ts` (`View`, `WindowView`) and `testing/fakeView.ts` come here, not
  in F5, since the loop shows the cursors and sets curswant through the
  view; F5 freezes them. A throw is rethrown after the engine is back in
  normal mode, so the ported throw tests expect `keys` to throw.

### F4 — Registries, the keymap and the frozen CommandContext

- **Scope**: write `registry.ts`, with every `define*` call of `editor.md`
  "The registries" and the `import.meta.glob` loading. Write `context.ts`:
  `MotionContext`, `ChangeContext`, `ExContext`, and options and messages.
  This is the API every feature task uses, and it is **frozen** here. Build
  the keymap per mode from the entries. Write two sample entries for each
  kind to prove the path: `h` and `l`, `d`, `iw`, `x`, and the ex command
  `:{n}`.
- **Files**: `core/{registry,context}.ts`, plus `core/motions/char.ts`,
  `core/operators/delete.ts`, `core/textObjects/word.ts`,
  `core/actions/simple.ts` and `core/ex/commands/lines.ts`, each holding
  only its sample.
- **Tests**: the keymap is prefix-free in every mode, and two entries never
  claim one key in one mode. A motion registered from a new file composes
  with `d`, counts and visual mode with no other edit.
- **Depends**: F3.
- **As built**: the samples sit in the files their wave-1 owner extends
  (`h l` in M1's `motions/char.ts`, `d` in O1's `operators/delete.ts`, `iw`
  in T1's `textObjects/word.ts`, `x` in A1's `actions/simple.ts`, `:{n}` in
  E2's `ex/commands/lines.ts`), not in files of their own that the owner
  would have to delete. Also here: `builtins.ts` (the glob; it checks what
  each file exports), `execute.ts` (the registries' `Executor`, the
  contexts, `createEngine`), `targets.ts` (a motion's text for an operator,
  `:help exclusive-linewise`, forced motions, blocks, merging), `change.ts`
  (one command's edits and cursors; F5 adds undo and insert sessions to
  it), `optionStore.ts`, a minimal `ex/dispatch.ts` (F11 replaces its line
  reading with `ex/parse.ts`), `actions/cmdline.ts` (`:`) and
  `options/indent.ts` (`ts sw et`, bound to the buffer's own options).
  Entries are exported values (`define*` returns them), not registered as
  a side effect, so a registry is an object a test can extend
  (`Registry.with`, `vim(…, { entries })`). Besides the doc's kinds there
  are aliases (`defineAlias`: `x` is `dl`), hooks (`defineHook`: `jump`,
  `bufferChange`, `mode`) and state (`defineState`).

### F5 — Change transactions, undo, insert sessions, `.`

- **Scope**: write `change.ts`: one command is one transaction, with edits
  per cursor, merged targets, one `pushEditOperations`, one undo group and
  the cursors after. Undo and redo (`u`, `CTRL-R`, counts, `Cmd+Z`) put back
  the cursors the change started from (`editor.md` "Undo"). Write the
  insert session: primitives through `WindowView.insert` (frozen here with
  `view.ts`) and an insert log of keys plus commits. Write `i`, `a`, `<Esc>`,
  `<BS>`, `<CR>`, `<Tab>` in insert mode, the count on an insert, and
  `repeat.ts` (the last change record, and `.` at every cursor).
- **Files**: `core/{change,view,repeat}.ts`, `core/testing/fakeView.ts`,
  `core/insert/basic.ts`, with tests. `view.ts` freezes `View` (model↔view
  positions, `viewLineRange`, `visibleViewLines`, `xOf`, `positionAtX`) and
  `WindowView`. `fakeView.ts` is monospace with a fixed wrap width, so
  display motions are unit-testable.
- **Tests**: port "u and CTRL-R … a count repeats them", "c and insert, dot
  repeat, undo", and `3ix<Esc>`. N cursors: one undo step; undo restoring
  three cursors; `.` from one cursor applied at three; insert typing at
  three cursors.
- **Depends**: F4.
- **As built**: `view.ts` and `fakeView.ts` came with F3 and are frozen
  here. The change's undo stops are in `execute.ts`'s `finish`; the insert
  session (its log, the count's repetitions, the record for `.`, `".`'s
  text), `.` (`Engine.repeatLast`), undo and redo, `feedKeys` and macro
  recording are the engine's, reached through `ChangeContext` (`undo`,
  `redo`, `repeatLast`, `feedKeys`, `startRecording`, `stopRecording`) and
  `InsertContext` (`undo`, `redo`, `breakUndo`, `lastInserted`); R2 builds
  `q` and `@` on them. `repeat.ts` holds the record and the log. `.` after
  a visual operator repeats the amount of text (an `amount` target), so R1
  only adds cases. Samples: `i` `a` in A3's `actions/insertEntry.ts`; the
  insert keys `<Char>` (typing) `<CR>` `<BS>` `<Del>` `<Tab>` in
  `insert/basic.ts` (`<Char>`, `<BS>` and `<Tab>` in insert mode only, so
  A5 adds replace mode's); `u <C-r> . <D-z> <D-S-z>` in `actions/history.ts`.
  `CTRL-R` puts back the cursors the change left, not Vim's start of the
  change (`editor.md` "Multiple cursors").

### F6 — The register store and the clipboard port

- **Scope**: write `registers.ts`, the register set of `editor.md`
  "Registers": named, append, numbered shift, small delete, black hole,
  read-only, one value per cursor, and the rules for spreading a put. Write
  the `ClipboardPort`, which remembers the split for text DevHub wrote
  itself.
- **Files**: `core/registers.ts`, with tests.
- **Interfaces**: F4.
- **Tests**: port "system clipboard register" and the register parts of
  "dd yy p P". A put spreads when the counts match and not otherwise. A
  foreign clipboard text ending in a line end is linewise.
- **Depends**: F4. It can run beside F5.
- **As built**: `RegisterStore` (`Registers` is the feature-facing
  interface, `ctx.registers` on `ChangeContext` and `InsertContext`),
  `Clipboard` over a synchronous `ClipboardPort` (`editor.md`
  "Registers"), given to `createEngine` with the file name for `"%`; `".`
  is the engine's last insert. F4's `d` deletes into the register; `.`
  after `"1p` puts `"2` (R1 adds cases). The harness's `vim.clipboard`
  stands for the system clipboard and `vim.register(name)` reads one.

### F7 — The Monaco adapter: buffer, view, key interception, IME

- **Scope**: write `MonacoBuffer`, which passes `TextBuffer` through to
  `ITextModel` and passes the F1 contract suite. Write `MonacoView`: carets
  as decorations outside insert mode, visual selections, highlights,
  scrolling and reveal, the `View` geometry, the insert primitives as
  Monaco's `type`, `deleteLeft` and the rest, and the cursor authority by
  mode. Write the capture `keydown` listener, the passthrough for
  compositions, the `paste`/`copy`/`cut` events, the readonly switch for
  IME, and the mouse reported to the engine. Write the commit-once IME rule
  (see `shell/grid/ime.ts`).
  The `View` geometry goes in `monaco/viewGeometry.ts` (the only file that
  touches the ViewModel's `coordinatesConverter`), with
  `wrappingStrategy: "advanced"`.
- **Files**: `src/editor/monaco/{buffer,view,viewGeometry,keys,ime,mouse}.ts`,
  `test/editor/*`.
- **Interfaces**: F1, F2, F3, F5 (`view.ts`).
- **Tests**: vitest for the pure parts (event to Key, the commit-once
  machine), and the F1 contract suite on `MonacoBuffer` over a real
  `ITextModel` (it runs in vitest under jsdom; `editor.md` "Text and
  positions" lists what the adapter must do to pass it). Electron: F0's no-leak
  list driven through the real engine; Alt+click adds a cursor; a drag
  enters visual mode; no Monaco default theme frame. Geometry with a
  proportional font: `gj`/`gk` across wrapped rows, `j` keeping a pixel x
  across lines of `iiii` and `WWWW`, and `positionAtX` round trips.
- **Depends**: F0, F3, F5.
- **As built**: `monaco/buffer.ts` (`MonacoBuffer`; the raw content event
  for undo's cursors is its one internal), `view.ts` (`MonacoView`; carets
  and highlights as decorations, the caret CSS injected until F9's
  `editor.css`), `viewGeometry.ts`, `keys.ts` (`readKey`, pure), `ime.ts`
  (the commit-once machine, pure), `mouse.ts`, and `input.ts`, the DOM
  listeners (keydown, `paste`/`copy`/`cut` as `<D-v>`/`<D-c>`/`<D-x>`,
  drop, compositions) over an `InputTarget` (the engine's `handleKey`,
  `handleCommit`, `mode`, `awaitsChar`; a `passThrough` for F9's command
  line). `options.ts` adds `wordWrap: "on"` and `wrappingIndent: "none"`.
  Off-screen rows are measured by scrolling to them and back, synchronously
  (`editor.md` "The view: Monaco"). One core change: `Engine.beginInsert`
  now always shows the engine's cursors to the view before the insert's
  primitives run, so `.` (and anything replayed before the key's own
  `show`) types where the command put the cursors, not where the view last
  showed them (`ax<Esc>l.` typed before the `b`, on `FakeView` as on
  Monaco). `page/main.tsx` runs the real engine on a constant text, with
  stand-ins for the theme, the clipboard and the command line. Electron
  (`test/editor/`, Linux and macOS alike): the no-leak invariants through
  the engine, three-cursor typing with auto-indent, `.` while readonly,
  every primitive, an IME composition through the DevTools protocol (one
  commit, none outside insert mode), the clipboard events, click, drag and
  Alt+click, DevHub's carets, no default-theme frame, and the geometry with
  a proportional font. The Mac's real input sources stay QA1's.

### F8 — Session: buffers, windows, layout tree, tab pages

- **Scope**: write `src/editor/session/`, the pure model of `editor.md`
  "Buffers, windows, tab pages": numbering that is never reused, the
  alternate buffer per window, split, close, only, move and exchange,
  `layoutRects`, geometric neighbours, tab new, close, move, next and
  previous, and the `:q` / `:qa` rules returning effects (E444, E37/E162 in
  Neovim's order, E89, E23, E93, E94). `:qa` that nothing stops returns the
  session to an empty editor: one tab page, one window, an empty untitled
  buffer (`editor.md` decision 2).
- **Files**: `src/editor/session/*.ts`, with tests.
- **Tests**: port `vimBuffers.test.ts` and `vimTabPages.test.ts` (as model
  tests). Add `:q` in the last window of the last tab page, and `:qa` with a
  hidden modified buffer.
- **Depends**: F1. It can run beside F2–F6.

### F9 — The Editor page in DevHub

- **Scope**: add `EditorBridge` to `ipc/contract.ts`, a preload
  (`preload/editor.ts`) and a `build-preloads.mjs` entry. Add `"editor"` to
  `SideTab` and lay the page out under the strip. Add the page to
  `keyboardChild`. Add the `show_editor` command on `Cmd+Q Cmd+E`, with an
  entry in the command table and the palette. Exempt the editor page in
  `editingCommandFor` (everything but paste). In the page, render the
  session with one Monaco editor per window of the current tab page, lay
  them out from `layoutRects`, keep and restore view state across tab
  pages, draw status lines, and add the tab line. Build the Monaco theme
  from DevHub's roles (`model/themes/monacoTheme.ts`, sharing the role
  computation with `neovimColorscheme`). Add `editor.css`, which resets
  Monaco's `cursor:pointer`, and extend `cursor.test.ts`. Persist the
  session per Workspace.
- **Files**: `ipc/contract.ts`, `preload/editor.ts`,
  `scripts/build-preloads.mjs`, `model/sideArea.ts`, `model/commands.ts`,
  `main/shell/{keyboard,editingCommands,windowLayout,…}.ts`,
  `src/editor/page/*`, `model/themes/monacoTheme.ts`,
  `main/editorHost/session.ts`.
- **Tests**: sideArea, commands and palette tests; the `editingCommands`
  exemption; the theme roles shared with Neovim's; page tests for the layout
  of 1, 2 and 3 windows, and the tab line.
- **Depends**: F0, F7, F8.
- **As built**: main: `EditorBridge` (`getEditorStart`, `saveEditorSession`,
  `onEditorTheme`, `readClipboard`, `writeClipboard`), `preload/editor.ts`,
  `main/editorHost/{editorHost,session}.ts` (sessions keyed by machine and
  folder in `editor-sessions.json`, debounced, atomic, flushed on quit; the
  theme told on every publication and appearance change), the `editor`
  layout child (`windowLayout.ts`, `LayoutInput.editors`; the keys by the
  `page` part on the エディタ tab), `ShellWindow.syncEditorViews`,
  `show_editor` on `Cmd+Q Cmd+E`, and the `editingCommandFor` exemption by
  the `editor.html` URL. `model/themes/monacoTheme.ts` builds Monaco's
  theme and the page's custom properties from `neovimRoles`. The page:
  `page/controller.ts` (the session, the models, one editor and engine per
  window of the current tab page, effects carried out after the engine
  call, view state across tab pages, `noteCursors` and `setModified` after
  each command, the clipboard copy read on focus and after each write),
  `frames.ts` (the pure layout: tab line, windows from `layoutRects`,
  status lines, separators, the command line row), `Chrome.tsx` (the
  chrome, and a least command line on `passThrough`, `handleLine` and
  `cancelLine`), `editor.css` (F7's caret CSS, Monaco's `cursor:pointer`
  rules reset; `cursor.test.ts`) and `probe.ts` (the Electron test's). One
  core change: `createEngine`'s optional `shared` (the registers, options
  and state every engine of a page shares). `input.ts`' `passThrough` also
  covers paste, copy, cut and drop. Buffers start empty (`initialText`,
  F10's seam). Gaps: `.`'s last change and macro recording stay per
  engine; `bufferChange` hooks run once per engine of a buffer, so two
  windows on one buffer hear a change twice; keys fed after a step that
  changes the current window still run in the old engine. Electron: two
  windows of `:vs`, registers shared across windows, the tab line and
  coming back to a tab page, the session sent to main.

### F10 — Files on the Workspace's machine

- **Scope**: write `main/editorHost/files.ts`: read with the UTF-8, NUL and
  size checks, BOM and EOL kept, and a hash. Write with the hash check
  (E949, `:w!`). Watch locally with `fs.watch` and poll on SSH at the
  cadence. Send changes to the page. In the page, apply the external-change
  policy table: reload as a minimal-diff undo step, the W12 conflict,
  E211. Ask about modified buffers in the Workspace close and app quit
  question (F12 later drops the quit question).
- **Files**: `main/editorHost/files.ts`, `src/editor/page/files.ts`,
  `core/reload.ts` (the pure minimal line diff).
- **Interfaces**: `Runtime` (`readTextFile`, `writeTextFile`, `stat`,
  `readdir`, `home`, `cadence`).
- **Tests**: on the local runtime and the runtime contract fake: a write
  refused after a change on disk; a reload keeping cursors and marks outside
  the change; a conflict flag; a deleted file.
- **Depends**: F9.
- **As built**: main: `main/editorHost/files.ts` (`EditorFiles`, one per
  Editor page, closed with it): `read` (stat, `readTextFile` of 16 MiB + 1
  (since raised to 256 MiB with a question past VS Code's limit: `editor.md`
  "Large files"),
  refused on NUL or U+FFFD, the BOM taken off and said, sha256 of the text
  as UTF-8), `write` (the hash checked again, `changed` for E949 unless
  `force`; the text through `runtime.exec` of `sh -c 'cat > "$1"'`, which
  keeps the mode on both machines, where the remote `writeTextFile` would
  chmod), `watch` (the page's loaded file buffers: `fs.watch` of their
  directories when the machine is `local`, else a poll at
  `cadence.repositoryPollMs`; a change is a path whose hash is not the one
  last read or written, a path being written is not looked at). Its tests
  run on `LocalRuntime` and on `SshRuntime` over a fake `ssh` (as
  `ssh.test.ts`'s). `EditorBridge` gains `readEditorFile`,
  `writeEditorFile`, `watchEditorFiles`, `onEditorFileChanged` and
  `tellEditorModified`; `EditorHost.unsaved` feeds the Workspace close's
  `unsavedEditors` (and so `--tell workspace close --discard-unsaved`), and
  `before-quit` asks once when any page has modified buffers
  (`confirmQuitWithEditorBuffers`; Cancel quits nothing; F12 removes it).
  The page: `page/files.ts` (each file buffer's `FileState`: loading,
  ready or refused, the base hash or `null` for not on disk, the BOM;
  `externalChange`, the policy table as a pure function; the messages) and
  the controller's file half: a model starts empty and takes the text with
  `setValue` when the read answers (undo starts there; a new `gen`, so its
  windows get engines at the session's cursors); inputs typed meanwhile
  are held and given after; a refused file is `readOnly` and never written,
  not even with `!`; a reload is `core/reload.ts` (common head and tail,
  Myers on the middle, whole past 2,000 differences; one undo step, each
  window's cursors carried through `cursorsThrough`); a deletion keeps the
  buffer modified (`savedAlt` never equal) with base `null`, so `:w` writes
  it back. Async results are the current window's message
  (`engine.setMessage`). One interface change: two `Effect`s in
  `session/model.ts`, `writeBuffer { buffer, force }` (`:w`) and
  `reloadBuffer { buffer }` (the seam for E3's `:e!`: the disk's text as one
  undo step, the conflict cleared). `ex/commands/files.ts` holds the least
  `:w[!]` (E32 untitled, E45 readonly without `!`), the file E3 extends.
  Gaps: windows of a buffer not on screen (other tab pages) keep their
  noted cursors through a reload, clamped when shown; a buffer's final line
  end is a last empty line, as Monaco has it ('fixeol' is not modelled);
  `:w {file}` and the rest are E3's. Electron: a file read, `x` then `:w`
  (the message, `[+]` cleared, main told), an external write reloaded and
  `u` back, a conflict with E949 and `:w!`, a deletion and `:w` back.

### F11 — The command line, messages, the pager and the ex parser

- **Scope**: while the command line (a real `<input>`) or the pager has
  focus, the page's capture listener gives special keys to the `cmdline.ts`
  reducer, and lets plain text and compositions through to the input. Write `ex/parse.ts`: ranges (`.`, `$`, `%`, `'a`, `/pat/`,
  `+N`, `'<,'>`), N-cursor spans, abbreviations, `!`, `|`, raw-argument
  commands and Vim's errors (E492, E477, E481, E488, E471, E464, E16, E20).
  Write the `defineEx` dispatch, with one ex line as one undo step. Write
  `cmdline.ts`, the pure reducer for history, CTRL-R, CTRL-W, CTRL-U, BS on
  an empty line and Tab hooks, and the DevHub-drawn command line row. Write
  the message line and the pager.
- **Files**: `core/ex/parse.ts`, `core/ex/dispatch.ts`, `core/cmdline.ts`,
  `src/editor/page/{CommandLine,Messages,Pager}.tsx`.
- **Tests**: port `vimCmdline.test.ts` and the parser parts of `vimEx`
  (through `vimExRun`), and the ex suite of `vimText.test.ts`
  (`canonicalExName`, `parseExCommand` ranges and names, `resolveExAddress`).
  N-cursor `.` spans are deduplicated.
- **Depends**: F4, F9.
- **As built**: `ex/parse.ts` reads a line into commands (`parseExLine`:
  the range's addresses, the name, `!`, register, count, the argument,
  each with its offsets in the line for E7's completion: `start`,
  `nameStart`, `argStart`, `end`; an error ends the line there).
  `ex/dispatch.ts` resolves each command as the buffer is when it runs
  (`resolveCommand`), and `ChangeContext.runEx` runs a line's commands in
  order, all of them one undo step (`EngineCore.oneUndoStep`, nested ones
  folded into the outermost), stopping at the first that fails, and
  **returns false then** (`3@:` stops at the first failing repetition).
  `ExSpec` gains `args: "required"` (E471), `register` and `count` (`:d x
3`: `ExCommand.register`, `ExCommand.count`, the count already applied to
  the spans), `zero` (line 0 kept; otherwise a 0 is 1), and a command with
  `args: "none"` always ends at `|`; `Registry.exMatches` (E464) and
  `exCommands()`. `ExCommand.spans` is `undefined` when no range was typed
  (each command picks its default: `exSpans(ctx, command, "." | "%")`);
  a range naming lines is one span, one relative to the cursor (`.`, `+N`,
  `;` after one, `.,.+N-1` from `{N}:`) one per cursor, `'<,'>` with a
  last visual mode of N selections one per selection (`lastVisual`;
  with one, the marks `<` `>`); spans are sorted and overlapping ones
  merged. Past the end is E16, except a line that is only a range
  (`:999`, the last line, as Vim's). A pattern address sets the last
  search; `\&` reads the last search too until E1 keeps a substitute
  pattern. An ex entry's `ctx.count` and `ctx.register` are `undefined`
  (the count typed before `:` is in the line). `actions/cmdline.ts`: `:`
  in visual mode leaves it before the line runs; the line goes to the `:`
  history (`exHistory`, `cmdline.ts`) and to `":`, run or failed, not
  by `@:`. `core/cmdline.ts`: the line's reducer (`cmdlineKey`,
  `cmdlineKeyRoute` says which keys the page gives it, `CmdlineEnv` with
  `complete` for E7's `<Tab>`) and the pager's (`pagerKey`). The engine:
  `lineStart` (`'<,'>`, `.,.+N-1`, used by the page, the harness and fed
  keys), a macro records a line after that start (or `<C-u>` and the
  whole line), fed keys type lines through the same reducer
  (`EngineOptions.cmdlineEnv`), and `cancelLine` of `:` leaves visual
  mode. The harness (`testing/vim.ts`) types lines through the reducer
  (`vim.cmdline` is the line being typed). The page: `CommandLine.tsx`
  (a paste is one line; 'incsearch' through
  `showIncsearch`, `<Esc>` puts the scroll back), `Messages.tsx` and
  `messages.ts` (a message is new by identity per engine; a line that
  said nothing stays on the row, `:3`), `Pager.tsx` (a message of more
  than one line; it has the focus until closed). F9's "dead band" was
  Monaco's scrollbar slider (shorter than the window with
  `scrollBeyondLastLine`): the windows have no scrollbars now
  (`monaco/options.ts`), as Vim's.

### F12 — Hot exit

- **Scope**: `editor.md` "Hot exit" (decision 8). Main keeps each modified
  buffer of a Workspace (text, path or untitled, the hash it was read at,
  cursors) in `<userData>/editor-hot-exit/` beside `editor-sessions.json`,
  written debounced while it is modified and dropped once it is written or
  its changes are dropped. The page restores them on load as modified
  buffers, a changed file on disk as the W12 conflict. Keep the undo
  history if a sound way exists over Monaco's model; otherwise say so in
  `editor.md` and start the restored buffer's undo at its text. Remove
  F10's app-quit question about modified buffers, since they are kept
  (a Workspace close still asks).
- **Files**: `main/editorHost/hotExit.ts`, `src/editor/page/hotExit.ts`.
- **Tests**: a modified buffer survives a page reload and an app restart
  with its text and cursors; a written buffer leaves nothing behind; a file
  changed on disk meanwhile restores as a conflict; untitled buffers.
- **Depends**: F10.
- **As built**: main: `main/editorHost/hotExit.ts` (`EditorHotExit`: one
  file per `sessionKey` in `<userData>/editor-hot-exit/`, named by its
  sha256 and holding the key, `{ version: 1, key, buffers }`, mode 0600,
  `.part` renamed over it, 1 s debounce, removed when the list is empty;
  an unsound file moved aside and said with the sessions' `refused`;
  `hotExitBuffers` checks what the page sends and names a bad record by its
  place only). `EditorHotExitBufferWire` (number, `file` with its path or
  `untitled`, text, base hash, BOM, the primary cursor) on
  `EditorStartWire.hotExit` and `saveEditorHotExit`. `EditorHost` gains
  `flushPages` (`flushEditor` to each page, which sends what is pending
  and answers `editorFlushed`, at most 1 s), awaited in
  `AppController.shutdown` before `flush` (so a quit also keeps the last
  300 ms of the session, which `app.exit` gave no `pagehide` for), and
  `workspaceClosed` (from where `editorShown` drops a Workspace that left
  the model) drops the Workspace's file, keyed as its page started. F10's
  quit question is gone (`bootstrapShell.ts`'s `editorBuffersAsked`,
  `quitWouldDropEditorBuffers`, `confirmQuitWithEditorBuffers`,
  `EditorHost.allUnsaved`); the Workspace close still asks. The page:
  `page/hotExit.ts` (`placeHotExit`: by number when kind and path match,
  else by path, else a new buffer at the kept cursor, every one loaded;
  `restoreFile`: the disk read through `externalChange` with the kept hash
  as base; `hotExitRecord`). The controller restores an untitled buffer in
  `makeModel` and a file one beside `takeRead` (`restore`): at its base
  `setValue` of the disk's text, then the kept text one undo step on
  (`keptOnTop`, `core/reload.ts`'s `reload`); a conflict or a deletion the
  kept text with `savedAlt` never equal. It sends the list from `save`
  with the session, only when a modified model's version changed. Gaps: a
  Workspace closed without its page having started this run (its エディタ
  tab never shown) keeps its file, since nothing asked about it; the undo
  steps before a restart are not kept (Monaco's stack is internal).
  Electron: a file, a file changed meanwhile and an untitled buffer
  across `webContents.reload()` (text, cursor, W12, `u` back to the disk's
  and to empty, `:w!`, the list emptied).

## Feature waves

Each task is one new file, or a few, under a registry folder, plus its test
file. Every task uses only the frozen interfaces of F1–F6 (and F8 and F11
where they are named).

- **Options.** A feature defines the options it reads (`defineOption`) in a
  file of its own, `options/<task>.ts` (`options/m1.ts` for 'whichwrap'),
  so no two tasks edit one file; `ts sw et` are the core's
  (`options/indent.ts`). E5 adds `:set` over every option, by name.
  `ctx.options` (`OptionsPort`: `find` `list` `get` `isDefault` `set`, over
  the current buffer) reaches them by name; it is for `:set` and its kin, a
  feature reads its own with `ctx.option(ref)`. `[editor.options]` is applied
  at startup by `OptionStore.startup` / `applyStartup` (`editor.md` "Options").
- **Tests across tasks.** The tasks of a wave land in any order, so a test
  uses only the F4–F6 samples, its own entries, and stand-ins for entries
  another task of its wave writes, given to the harness under that entry's
  id (`vim(text, { entries: [standIn] })`; one with a built-in's id
  replaces it). A case that needs the real entries of two tasks waits for
  R1 or the task after both.

### How a feature task works

Everything below is in `apps/desktop/src/editor/core/`; read `registry.ts`
(every `define*` and its fields), `context.ts` (every context) and the
samples first. A feature is one file under a registry folder that
**exports** its entries; `builtins.ts` finds it, and no list is edited.

- **A motion** (`motions/<family>.ts`): `export const x = defineMotion({ id,
keys, type, run(ctx, cursor, count) })`. `run` returns the position (or a
  `MotionResult` with this time's `type` / `wantX`), or `undefined` where it
  fails at that cursor. **A count that runs out part-way** follows Vim's
  source for that motion: where Vim moves as far as it can and succeeds
  (`j k + - _ $ h l`), clamp; where it moves and still beeps (`w b e ge W B
E gE` when the walk fails, `gj gk g$`), return `{ pos, partial: true }`:
  the cursor moves, the motion counts as failed at that cursor (the command
  fails if it failed at every cursor, so a macro stops), and after an
  operator a partial result gives no target (return a plain result where
  Vim lets the operator go on: `d5w` at the end); where Vim fails without
  moving (`f t ; , } { ) ( ]] [[`), return `undefined`. Check each in
  real Vim (a macro stops on a beep). `noExclusiveAdjust: true` exempts
  an exclusive motion's end at column 1 from `:help exclusive-linewise`
  (`d<BS>` at a line start joins the lines). `buffer` names another
  buffer the position is in (`` `A ``): the executor shows it in the window
  through the session; only from an `absolute` motion with no operator,
  outside visual mode. It reads `ctx.buffer`, `ctx.view`
  (for anything on screen: `j k gj` through `positionAtX` with `cursor.wantX`), `ctx.count`
  (raw: `G` vs `3G`), `ctx.chars` (`f`), `ctx.operator` (`cw`, `dw`, `dl`).
  Set `wantX: "keep"` for vertical moves and `"eol"` for `$`, `jump` for
  jumps, `absolute` for positions in the file (they collapse the cursors),
  `numbered` for the motions whose deletes always go to `"1` (`:help
quote_number`: `% ( ) \` / ? n N { }`, and `_ # g_ g#`, which search
as `/`does in Vim's`normal_search`; M5, M6, S1, S2 and K1 set it on
theirs; `d` reads it off the target, no motion id is listed anywhere).
  It then works with every operator, a count and visual mode.
- **An operator** (`operators/<family>.ts`): `defineOperator({ id, keys,
run(ctx, targets) })`. Each target is a `TypedRange` (`char` end
  exclusive, `line`, `block`) with the index of its cursor; make edits with
  `ctx.edit(range, text)` (coordinates before the command, one batch) and
  place each cursor with `ctx.placeCursor(target.cursor, …)`: a position
  (mapped through the edits), `{ lineNumber, x: cursor.wantX }` (keep the
  column), or `(after) => …` from the text after (`after.rangeOf(edit)`).
  Store text with `ctx.registers.yank` / `delete` (`targetText` gives the
  lines). `ctx.startInsert()` goes on into insert mode (`c`). The doubled
  form (`dd`, `gUU`) is a `line` target, free. **A visual-mode change that
  `.` repeats is an operator bound in visual mode** (`modes: ["visual"]`,
  `charsAfterTarget` for a character after it: visual `r`), never an
  action: the engine gives it the selections as targets, and `.` from
  normal mode gives it the same amount of text from each cursor (block `I`
  `A` `r`, `J`, `u`). The registry throws for an action that is
  `repeatable` in visual mode. Overlapping blocks of several cursors merge
  line by line; blocks side by side on the same lines stay apart.
- **A text object** (`textObjects/<family>.ts`): `defineTextObject({ id,
keys, run(ctx, cursor, count, kind) })` returns a `char` or `line`
  `TypedRange`. In visual mode the selection becomes that range (a `line`
  one makes the mode linewise, a `char` one in linewise visual mode
  charwise: `Viw`), so the visual extension is the object's own
  reading of `cursor.anchor`. The range's start becomes the anchor; with
  `keepsDirection: true` a selection whose head is before its anchor keeps
  that direction instead, the range's start becoming the head, so the
  object extends it backward (Vim's `iw` `is` `ip`; not its block, tag or
  quote objects). With `bare: true` its keys are bound bare, after an
  operator and in visual mode, not after `i` / `a` (`gn` `gN`; `kind` is
  `"inner"`); a normal-mode form of the same keys is an action of its own.
- **An action** (`actions/<family>.ts`): `defineAction({ id, keys, modes,
repeatable, run(ctx, count) })`, with the same `ChangeContext` as an
  operator, plus `ctx.enterMode`, `ctx.startInsert({ count, beforeEach
})` (`beforeEach(ctx, repetition)` runs as the insert begins and at `.`
  with `repetition` 0, and before each of the count's repetitions with 1,
  2, …, unlogged; the insert types on where its edits and placements
  leave the cursors. `o` is `startInsert({ count, beforeEach: (c) =>
c.insert.newline() })` from the line end; `O` opens its line above with
  an edit at 0, and at a repetition is a newline after the text typed, as
  Vim's), `ctx.undo` / `redo` /
  `repeatLast` / `feedKeys`, macro recording, and `ctx.view` for
  scrolling. A key that is other keys (`D` is `d$`) is
  `defineAlias({ id, keys, to })`.
- **An insert-mode key** (`insert/<family>.ts`): `defineInsertAction({ id,
keys, modes, run(ctx) })`, typing through `ctx.insert` (Monaco's
  commands at every cursor) or editing with `ctx.edit` and
  `ctx.placeCursor` (replace mode; text that differs per cursor or has a
  line break, as `i_CTRL-R`'s spread: `insert.type` types one line, the
  same at every cursor). `<Char>` is the entry of plain typed characters,
  insert mode's in `insert/basic.ts`; replace mode's is A5's. `<Commit>` is
  the entry of an IME commit, run after Monaco has typed it before each
  cursor (`ctx.chars[0]` is the whole text; replace mode's in
  `insert/replace.ts` overwrites). After an insert key the engine gives
  the view its cursors at once, so one that edits with `ctx.edit` needs no
  care for `.` or a count. `i_CTRL-O` is `ctx.oneNormalCommand()`; a key
  that is "`CTRL-O` and a normal-mode key" (the GUI keys `<D-s>` `<D-f>`
  `<D-a>` in insert mode) is `ctx.oneNormalCommand([key])`: the keys are
  taken in that normal mode at once, and are not in the insert log.
- **Options** a feature reads: `defineOption<boolean>({ … })` (give the type
  argument) in `options/<task>.ts`, read with `ctx.option(ref)`; a key
  bound only while one is on is `when: { option, is }`. **State** kept
  between commands: `defineState`, `ctx.get` / `ctx.set`. **Hooks**:
  `defineHook({ on: "jump" | "bufferChange" | "mode" | "inputDone" })`; a
  `mode` event carries `operator`, the id of the operator whose command
  changed the mode (`vd`; none for `<Esc>`, `v`, a click). `inputDone`
  comes once after every input the engine handled without an error (a
  key, a commit, a command line, a click), command or not: a hook that
  draws from the state draws then, through `ctx.view` (the search
  highlights; draw only when what is drawn changed, it runs on every key).
- **Tests** (`<file>.test.ts` beside it): `vim("he|llo").keys("dw").is("he|")`
  (`testing/vim.ts`, the notation in `testing/notation.ts`): `.commit(text)`,
  `.isMode`, `.register(name)`, `.clipboard`, `.option(name)`,
  `.engine.lastFailed` / `.engine.message`, `.view` (the `FakeView`: `{ view:
{ wrap, height, width } }`), `{ options }`, `{ entries }` for stand-ins. Add at
  least one N-cursor case. A stand-in for another task's entry takes that
  entry's **exact id**, or it and the real one both claim the key once it
  lands: `wordForward` (`w`), `findForward` (`f`), `change` `yank` `delete`
  (`c y d`), `put` (`p`), `left` `right` (`h l`); write those ids in your
  own entries too. The core's own tests bind `<F2>`–`<F10>` (and use
  `<F12>` as a key nothing has), so no feature binds those keys. The
  keymap checks run on every registry, so a
  key claimed twice or a prefix clash fails every test at once: the message
  names both entries.
- **Never edit** `registry.ts`, `context.ts`, `engine.ts`, `execute.ts`,
  `parser.ts`, `change.ts`, `targets.ts`, `registers.ts`, `view.ts` or
  `testing/` in a feature task. If the interface cannot say what the
  feature needs, stop and say so.

### Wave 1: after F6. All tasks are parallel

| Id  | Scope                                                                                                                                                                                                                                                                                                                            | Files                                      | Port from                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| M1  | `h j k l <BS> <Space>` arrows, `0 ^ $ g_ \| gM`, curswant as a pixel x (`wantX`, through `View`), 'whichwrap' `b,s`                                                                                                                                                                                                              | `motions/char.ts`, `motions/line.ts`       | "h j k l and counts", "line motions"                           |
| M2  | `w W b B e E ge gE`, by script; `cw`/`cW` as `ce`/`cE` and `dw` at the end of a line (Vim's own place for them: the `w` motion sees `ctx.operator`)                                                                                                                                                                              | `motions/word.ts`                          | "word motions", the "words end where the script changes" suite |
| M3  | `gg G {N}G + - _ <CR>`, 'startofline' off                                                                                                                                                                                                                                                                                        | `motions/file.ts`                          | "line motions"                                                 |
| M4  | `f F t T ; ,`, an IME commit as the character                                                                                                                                                                                                                                                                                    | `motions/find.ts`                          | "f t F T ; ,"                                                  |
| M5  | `%` and `{N}%` (one key, one entry: `absolute` with a count), `[( [{ ]) ]}` (skipping quoted brackets)                                                                                                                                                                                                                           | `motions/bracket.ts`                       | "% matches brackets across lines"                              |
| M6  | `( ) { } [[ ]] [] ][`                                                                                                                                                                                                                                                                                                            | `motions/block.ts`                         | —                                                              |
| T1  | `iw aw iW aW is as ip ap`, counts, visual extension                                                                                                                                                                                                                                                                              | `textObjects/{word,sentence,paragraph}.ts` | "text objects", "take counts"                                  |
| T2  | `i" a" i' a' i\` a\``                                                                                                                                                                                                                                                                                                            | `textObjects/quote.ts`                     | "text objects"                                                 |
| T3  | `i( a( ib i{ iB i[ i<` …, counts                                                                                                                                                                                                                                                                                                 | `textObjects/bracket.ts`                   | "text objects take counts"                                     |
| T4  | `it at`                                                                                                                                                                                                                                                                                                                          | `textObjects/tag.ts`                       | —                                                              |
| O1  | `d c y`, `dd cc yy` (the forced motions and `:help exclusive-linewise` are `targets.ts`'s: O1 tests them through its operators), the numbered and small-delete registers                                                                                                                                                         | `operators/{delete,change,yank}.ts`        | "operators with motions and counts", "dd yy p P"               |
| O2  | `> < >> <<` ('shiftwidth'), `=` (keep the previous line's indent until LSP)                                                                                                                                                                                                                                                      | `operators/shift.ts`                       | "> and <"                                                      |
| O3  | `gu gU g~ g? guu gUU g~~ g??`, `~` and 'tildeop' (two entries on `~`, an action and an operator, each `when` the option is off or on)                                                                                                                                                                                            | `operators/case.ts`                        | —                                                              |
| O4  | `gq gw gqq gww` at 'textwidth' (79 when 0), `J gJ`                                                                                                                                                                                                                                                                               | `operators/format.ts`, `actions/join.ts`   | "o O A I x r J" (J)                                            |
| A1  | `x X <Del> s S r r<CR> C D Y` (`X s S C D Y` are aliases, as `x` is)                                                                                                                                                                                                                                                             | `actions/simple.ts`                        | "o O A I x r J"                                                |
| A2  | `p P gp gP ]p [p ]P [P`, spread over N cursors                                                                                                                                                                                                                                                                                   | `actions/put.ts`                           | "dd yy p P with counts"                                        |
| A3  | `i a I A gi gI o O` (o/O through the host's newline), counts                                                                                                                                                                                                                                                                     | `actions/insertEntry.ts`                   | "o O A I x r J"                                                |
| A4  | `CTRL-A CTRL-X`, 'nrformats' `bin,hex`                                                                                                                                                                                                                                                                                           | `actions/increment.ts`                     | —                                                              |
| A5  | `R` replace mode, `<BS>` restoring                                                                                                                                                                                                                                                                                               | `insert/replace.ts`                        | —                                                              |
| A6  | Insert `CTRL-W CTRL-U` (undo break first) `CTRL-H CTRL-R{reg} CTRL-O CTRL-T CTRL-D CTRL-E CTRL-Y CTRL-A`                                                                                                                                                                                                                         | `insert/keys.ts`                           | —                                                              |
| U1  | Display motions and scrolling, all through `View` (view lines, not model lines): `gj gk g0 g^ g$ gm`, `H M L`, `CTRL-Y CTRL-D CTRL-U <PageUp> <PageDown> zt zz zb z<CR> z. z-` (`CTRL-E CTRL-F CTRL-B` are Wave P's keys, as in the master's Neovim). Tested on the fake monospace view; F7's Electron tests cover real wrapping | `actions/scroll.ts`, `motions/display.ts`  | —                                                              |

### Wave 2: each task after the wave 1 tasks it names

| Id  | Scope                                                                                                                                                                                                                                                                                                                                                  | Files                                                 | Needs         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ------------- |
| V1  | `v V`, `o`, `gv`, `{count}v`, operators and actions on the selection, `:` with `'<,'>` spans                                                                                                                                                                                                                                                           | `actions/visual.ts`                                   | O1            |
| V2  | `<C-v>`, `O`, `$`, block `I A c r d y p`, block registers, block to N cursors; after a block insert `<Esc>` keeps the N cursors and a second `<Esc>` collapses them (`editor.md` decision 3)                                                                                                                                                           | `actions/visualBlock.ts`                              | V1, A2, A3    |
| V3  | Visual `J gJ u U ~ r p P > < = gq * # @`                                                                                                                                                                                                                                                                                                               | `actions/visualMisc.ts`                               | V1, O2–O4     |
| S1  | `/ ? n N`, offsets, the JS regex table, `E383`, ignorecase/smartcase, wrapscan, history; port the pattern suite of `vimText.test.ts` (`regexError`, `patternMatchCase`)                                                                                                                                                                                | `core/search.ts`, `motions/search.ts`                 | M1            |
| S2  | `* # g* g# gd gD gn gN`, word under the primary                                                                                                                                                                                                                                                                                                        | `motions/searchWord.ts`, `textObjects/searchMatch.ts` | S1, M2        |
| S3  | hlsearch / incsearch / CTRL-L / `:noh` decorations                                                                                                                                                                                                                                                                                                     | `actions/highlight.ts`                                | S1            |
| K1  | Marks `m{a-zA-Z}`, the special marks, following edits, uppercase file marks                                                                                                                                                                                                                                                                            | `actions/marks.ts`, `motions/mark.ts`                 | F8            |
| K2  | Jump list `CTRL-O CTRL-I <Tab> :jumps`, change list `g; g, :changes`                                                                                                                                                                                                                                                                                   | `core/jumps.ts`, `actions/jumps.ts`                   | K1            |
| R1  | `.` over every kind: a visual repeat by amount, `"1p...`, a count replacing the count                                                                                                                                                                                                                                                                  | `core/repeat.test.ts` (additions)                     | O1, A1–A3, V1 |
| R2  | Macros: `q{reg}` recording keys and commits, `@ @@ @: Q`, counts, visual `@`, stop on failure                                                                                                                                                                                                                                                          | `actions/macro.ts`                                    | R1            |
| MC1 | `gb gB <D-d> <D-S-l> <D-M-Down> <D-M-Up>`, Esc collapsing, Alt+click                                                                                                                                                                                                                                                                                   | `actions/multiCursor.ts`                              | S2            |
| W1  | `CTRL-W` keys of `editor.md` (h j k l w W p t b s v n c q o = \_ \| + - < > H J K L T x r)                                                                                                                                                                                                                                                             | `actions/windows.ts`                                  | F8, F9        |
| B1  | `gt gT {N}gt`, `]b [b ]B [B`, `CTRL-^`                                                                                                                                                                                                                                                                                                                 | `actions/tabsBuffers.ts`                              | F8            |
| SU1 | vim-surround: `ds cs cS ys yS yss ySS S gS`, one undo step, `.`, N cursors. **As built**: the tag is character arguments up to `>` or `<CR>` (`editor.md` "Character arguments of variable length"); visual `S` is no longer V1's `visualChangeLines`; `ySs` is not bound (it would make `yS` a prefix in `y`'s table); a `T` tag is read again at `.` | `operators/surround.ts`                               | T1–T4, R1     |
| F1d | Folding `zo zO zc zC za zA zv zR zM zj zk [z ]z` on Monaco's indentation folding (import `features/folding/register.js` in `monaco/load.ts`, the one place features are loaded)                                                                                                                                                                        | `actions/fold.ts`, `monaco/load.ts`                   | U1            |
| G1  | GUI clipboard keys `Cmd+C/X/V` by mode, `Cmd+A`, `Cmd+S`, `Cmd+F`                                                                                                                                                                                                                                                                                      | `actions/gui.ts`                                      | F6, V1        |

### Wave P: the file finder, live grep and the file tree, after F10

The master's Neovim (dotfiles `neovim/lua/plugins/{interface,core}.lua`,
`lib/grep.lua`) is the model: snacks' `files` and `grep` pickers and
nvim-tree. Not feature-rich: what that setup uses, nothing more. The keys
began as the dotfiles' normal-mode keys; those that open a list are on
Command now: `<D-e>` files, `<D-f>` live grep, `<D-t>` buffers, `<D-s>` resume the last picker,
`<M-e>` the file tree (DevHub's own key for it is `<D-q>b`, from any pane).

| Id  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Files                                                                                                                                                                                   | Needs      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| P0  | Search on the Workspace's machine: `listFiles(root)` and `grep(root, pattern, glob?)` through `Runtime.spawnStream` with DevHub's own ripgrep, `Runtime.rgProgram()` (the one in the app, `out/rg`, for a local Workspace; the one delivered to `~/.devhub-server/rg/<version>` for an SSH Workspace, `docs/remote-ssh.md`; never the PATH's or the host's own, as for tmux; a build or host without it is an error with the reason, which the picker shows). Files: `rg --files --hidden --no-ignore-vcs -g '!{.git,node_modules,target,.mypy_cache,__pycache__}'`; grep: `rg --vimgrep --sort=path` with the same filters. Streamed, cancelled when superseded, capped (a count shown when capped). An `EditorBridge` method pair and its contract tests (local runtime and the contract fake)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `main/editorHost/search.ts`, `ipc/contract.ts`                                                                                                                                          | F10        |
| P1  | The picker: DevHub's one list (`docs/native-picker.md`, "One list": `Picker`, `model/picker.ts`, `model/fuzzy.ts`) as a panel at the top of the windows, rows of a file glyph, the base name and its folder dimmed, the matched characters marked, a preview beside them (a read-only Monaco on the file with the line revealed). Keys: the one list's (`<CR>` opens in the current window, `<C-v>` in a split to the left, `<C-x>` in one above). Sources: files (`<C-e>`, from P0), buffers (`<C-t>`), resume (`<C-s>`, the last picker with its query and the row it was on)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `page/picker/*` (the candidates, their rows, the preview; the keys that open a picker are the page's, taken before the engine as FT1's `<C-b>` is: the session port reaches no page UI) | P0, F8, F9 |
| P2  | Live grep (`<C-f>`): each change of the query reruns P0's grep (debounced; the old run cancelled), `pattern -- -g glob` as `lib/grep.lua` parses it, rows `path:line:col text` with the match highlighted, `<CR>` opens at the match. `<C-q>` sends the query as a whole grep to a result list buffer (read-only, `<CR>` jumps; the quickfix list itself is later)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `page/picker/grep.ts`                                                                                                                                                                   | P1         |
| FT1 | The file tree: a left pane of the Editor page, toggled by `<C-b>` / `<M-e>`, focus moves with `CTRL-W h/l` (W1) or the same keys. Lazy `readdir` through the Runtime, refreshed by F10's watcher, dotfiles shown (nvim-tree `git.ignore = false`), indent markers, folder and file glyphs. Keys: `j k` move, `l` (closed folder: open; open folder: go into it; file: open), `h` (open folder: close; else: go to the parent and close it), `<CR>` / `o` open (in the Editor window last used), `<C-v>` / `<C-x>` open in a new window right / below it, `;` `+` `<C-CR>` make the node the root, `-` root up, `q` closes, `a` create (a trailing `/` makes a folder), `r` rename, `d` delete (asked in the quick pick), `R` refresh, `/` filter by name. Width kept per Workspace. **As built**: `page/fileTree/model.ts` (pure state and keys; also `gg G`, `<C-w><` `<C-w>>` resize, `<Esc>` clears the filter), `tree.ts`, `FileTree.tsx` (VS Code's Explorer look; a click opens, the sash drags the width), CSS in `editor.css`; main: `EditorFiles` `list` `create` `rename` `remove` `watchDirectories` (an `fs.watch`, or the poll), the questions through the quick pick (`askEditor` → `picker.ask`), the place in `editor-sessions.json` (`trees`, `EditorStartWire.tree`). `CTRL-W h` past the windows' left edge is `SessionPort.pastEdge`, which the controller answers with the open tree (`leftOfWindows`, focused once the command settles). No registry entry reaches the page otherwise, so `page/main.tsx` routes the keys: the tree's while its pane has the focus, and `<C-b>` in normal mode with nothing pending. `<M-e>` never arrives: keys are named by character, and Option+e is a dead key on a Mac and `e` on Linux. A rename moves the buffers under it to the new path. Gap: a local symlink to a directory lists as a file (`Runtime.readdir`) | `page/fileTree/*`, `main/editorHost/files.ts` (create, rename, delete)                                                                                                                  | F10, F9    |

### Wave E: ex commands, after F11. All tasks are parallel

| Id  | Scope                                                                                                                                                                                                | Files                                                                                                         | Needs        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ |
| E1  | `:s` with flags `&cegiInp#lr` and the `c` question, `:& :&& :~ &`, `:g :v`, inccommand preview; port `vimText.test.ts`'s `parseSubstitute` / `parseGlobal` cases                                     | `ex/commands/substitute.ts`, `ex/commands/global.ts`                                                          | S1           |
| E2  | `:d :y :m :t :co :j :> :< :pu :norm :sort :{n} :undo :redo :ma :k :reg :di :marks := :ret :le :ri :ce :@`                                                                                            | `ex/commands/lines.ts`, `ex/commands/info.ts`                                                                 | R2 (`:norm`) |
| E3  | `:w :w! :w {f} :w >> :[range]w :wa :up :sav :r :e :e! :ene`, file names with `%` modifiers and `~`, completion of the typed directory, `ZZ ZQ`                                                       | `ex/commands/files.ts`, `core/fileNames.ts`                                                                   | F10          |
| E4  | `:sp :vs :new :vne :q :q! :wq :x :clo :on :qa :qa! :wqa :xa :tab* :b* :ls :bd :bw`; `:qa` back to an empty editor; `:restart` (reload the page, keeping the session and unsaved buffers through F12) | `ex/commands/{windows,tabs,buffers}.ts`                                                                       | F8, F9, F12  |
| E5  | `:set` (every form: `no` `inv` `!` `?` `&` `=` `+=` `-=`), the option table, `[editor.options]`                                                                                                      | `ex/commands/set.ts`, `options/*.ts`                                                                          | F11          |
| E6  | `:! :{range}! :r ! :[range]w !`, `%` and `!` expansion, CTRL-C cancel, output in the pager; port `vimText.test.ts`'s `expandShellBang` / `expandShellPercent` cases                                  | `ex/commands/shell.ts`, `main/editorHost/shell.ts`                                                            | F10          |
| E7  | Command-line Tab completion and its menu (commands, files, options, buffers), shown as you type                                                                                                      | `core/cmdlineComplete.ts` (its menu is now the one completion menu: `docs/keybindings.md` "The command line") | E3, E5       |

**Gaps closed after W1, E1 and E4** (one task over the core, the session
and the page; the interface changes it made):

- `SessionPort` (and `SessionHost`) gained `geometry()` and
  `pastEdge(direction)` (`session/host.ts`, `editor.md` "The session
  port"), so `CTRL-W h j k l` (and their `<C-h>`… forms), `CTRL-W + - < >
_ |`, a count on `CTRL-W s v n` and `:{N}sp :{N}vs :{N}new :{N}vne` are
  in. `SessionStore` takes options (`live`, `geometry`, `pastEdge`); the
  page's `live` makes each buffer's `modified` its model's now (`:s/a/b/
| x`, `… | qa`).
- `ExSpec.range` may be `"number"`: a range of numbers that are not lines
  (`:3b`, `:2,4bd`, `:%bd`, `:0tabnew`, `:$tabnew`, `:3sp`), given as one
  span in `ExCommand.spans` (`$` is `Infinity`), any other address E14.
  `:sp :vs :new :vne :tabnew :tabe` expand `%`, `#` and `~` in their file
  (`fileArgument`, `ex/commands/files.ts`).
- `:restart` is the `restartEditor` effect (`session/model.ts`): the
  controller reloads the page, last; hot exit carries the buffers through
  (`test/editor`'s `:restart` case).
- 'inccommand': the page previews the `:s` a typed line ends with
  (`substituteLinePreview` resolves its spans without changing the last
  search; `page/controller.ts` `previewCommand`).
- `ChangeContext.ask(question, answer)` and `Question` (`context.ts`), on
  the engine's `suspendForKey` / `question` / `withdrawQuestion`
  (`EngineCore`): a command asks for one key, each answer a command of its
  own in the asking command's undo step; `:s///c` uses it
  (`confirmEach`, `editor.md` "The command line, messages and status
  lines").
- `ChangeContext.cursorsNow`: the cursors after the command's `runEx` and
  `feedKeys` so far (`:g` places the cursor after its commands).

### Last

- **ST1** (FEATURE): a visual-stability scenario, `editor`. The
  `test/stability/` suite was removed with the Neovim editor; a scenario now
  starts from the app harness (`apps/desktop/test/harness/app.mjs`) and
  brings its own frame recording. It covers: the page opened (no Monaco default theme
  frame and no native caret flash), typing in insert mode, `<Esc>`, a split,
  a tab page switch, a theme change, a reload of an external change, and
  three cursors. Needs F9, F10, MC1.
- **QA1** (on a Mac, by a person or an agent with a Mac): the "To verify on
  a Mac" list in `editor.md` "IME and Japanese input", plus Cmd+C/V with
  the system clipboard and an SSH Workspace's file written while an Agent
  edits it. Needs everything above.

## Waves at a glance

```
FOUNDATION  F0 ──────────────┐
            F1 → F2 → F3 → F4 → F5 ─┬→ F7 → F9 → F10 → F12
                           └→ F6 ───┘        ↑      └→ F11
            F8 (from F1) ────────────────────┘
WAVE 1      (after F6)  M1–M6 T1–T4 O1–O4 A1–A6 U1          21 in parallel
WAVE 2      (as named)  V1 V2 V3 S1 S2 S3 K1 K2 R1 R2 MC1 W1 B1 SU1 F1d G1
WAVE P      (after F10) P0 → P1 → P2, FT1
WAVE E      (after F11) E1–E7                               7 in parallel
LAST        ST1, QA1
```

Wave 1 depends only on the pure core (F1–F6), not on Monaco or the page, so
it can start while F7–F11 are still being built.

## Phase 2: language servers, extensions, containers, Copilot

**Order now (the master, to save effort):** two lines first — LSP (X1 → X4
→ LS1 → LS3/LS4/LS2/LS10 …) and extensions (X1 → XT3 → XT4–XT12 → the
Review extension RV1–RV4). Deferred until those land: CW6, CW7, CW8,
CP1–CP2, DK*, PH*, ST2. XS3/XS4 are re-checked against the std rule in
editor-extensions.md before starting. Gaps found along the way are
recorded in the rows' "As built" notes, not elsewhere.

The design is [`editor-extensions.md`](editor-extensions.md) and
[`container-workspaces.md`](container-workspaces.md). The rules above
still hold (`CLAUDE.md`, the frozen interfaces, one file per feature where
a registry is involved, docs updated with behaviour). Phase 2 adds these:

- **Model.** Opus takes the foundation and the hard parts: interfaces
  frozen for others, concurrency, cross-process protocols, the engine. A
  Sonnet agent can do every other task from its row, the design and the
  files it names.
- **Interfaces.** A foundation task's interfaces are frozen once it is
  merged, as in phase 1. A later task that finds one short stops and says
  so.
- **Other repositories.** A task in another repository names it in **Repo**.
  Its work and push rules are that repository's, and it starts from the
  DevHub tag that has the API it needs.
- **The master's decisions** are each design's "The master's decisions"
  section. A question still open in a design's "Open questions" is taken
  as its recommendation until answered, and a task built on one says so
  in its report (`editor-extensions.md` has none left: where the Review
  extension lives and its keys in the file are its decisions 11 and 12).
- **Order.** The Review extension is the first extension carved out and
  the API's proving ground: the XT tasks it needs come first, its RV tasks
  directly after them. Docker and Pahcer need RV4 (their Needs say so);
  the rest of the XT tasks and Copilot go by their Needs and are taken up
  after RV when agents are scarce.

### Summary

| Id  | Model  | Needs       | Repo |
| --- | ------ | ----------- | ---- |
| XN  | Opus   | —           |      |
| XD  | Opus   | —           |      |
| CW1 | Opus   | —           |      |
| CW2 | Opus   | CW1, XD     |      |
| X1  | Opus   | XN, XD, CW1 |      |
| X2  | Opus   | —           |      |
| X3  | Opus   | —           |      |
| XM  | Opus   | —           |      |
| X4  | Opus   | X1, X3      |      |
| X5  | Sonnet | —           |      |
| X6  | Sonnet | —           |      |
| CW3 | Sonnet | CW2         |      |
| CW4 | Sonnet | CW2         |      |
| CW5 | Sonnet | CW2         |      |
| CW6 | Opus   | CW2, X4     |      |
| CW7 | Opus   | CW3         |      |
| CW8 | Sonnet | CW2         |      |

**CW5 as built** (`container-workspaces.md`, "Where things run"):

- The page's `ShellRequest` (and `ShellRequestWire`) gained `machine?: true`
  (`:machine`) and `paths?` (offsets in `command` of the machine's absolute
  paths `%` inserted: `expandShellPercent` returns them, only when there
  are any). A path relative to the folder stays relative, which is right in
  the container since the folder is mapped.
- `:machine` is a parse-level modifier (`ParsedCommand.machine`,
  `ExCommand.machine`): `machine` written whole before the range and name,
  repeatable, and alone E471. An entry takes it only with
  `ExSpec.machine: true` (`!`, `:r`, `:w`; others get `E: :machine takes
only a shell command`, as do `:machine r file` and `:machine w file`,
  through `refuseMachine`).
- Main: `runShellRequests(targets, root, requests, cancel)` takes
  `ShellTargets { machine: Runtime; toolchain(): Promise<ToolchainRuntime> }`.
  The toolchain is asked only when a request is not `:machine`'s, so
  `:machine` works with Docker down. In the toolchain the cwd is
  `paths.toToolchain(root)` and each `paths` entry is renamed the same way
  (only when the map has mounts); a folder or path not in the container is
  an `E:` error, never the machine's spelling. `EditorHostPorts` gained
  `toolchain(workspaceId)`, `runtime` stays the machine's.
  | LS1 | Opus | X1, X4, X5 | |
  | LS2 | Sonnet | LS1, XM | |
  | LS3 | Sonnet | LS1, X2 | |
  | LS4 | Sonnet | LS1, X2, X6 | |
  | LS5 | Sonnet | LS1, X2 | |
  | LS6 | Opus | LS1 | |
  | LS7 | Sonnet | LS6, X2 | |
  | LS8 | Sonnet | LS6, X2 | |
  | LS9 | Sonnet | LS6, X2 | |
  | LS10 | Opus | LS1, XM | |
  | LS11 | Sonnet | LS1, X6 | |
  | LS12 | Sonnet | LS1, XM | |
  | LS13 | Sonnet | X3 | |
  | XT1 | Opus | — | |
  | XS1 | Opus | XT1 | |
  | XS2 | Sonnet | XT1 | |
  | XT2 | Sonnet | XT1, X5, XN | |
  | XT3 | Opus | X1, XT1, XT2, XS1 | |
  | XT4 | Opus | XT3 | |
  | XT5 | Sonnet | XT3 | |
  | XT6 | Opus | XT3 | |
  | XT7 | Sonnet | XT6 | |
  | XT8 | Sonnet | XT6 | |
  | XT9 | Opus | XT6 | |
  | XV1 | Opus | XT9 | |
  | XT10 | Sonnet | XT3 | |
  | XT11 | Sonnet | XT3 | |
  | XT12 | Sonnet | XT3 | |
  | RR1 | Opus | XT1 | statiolake/review-relay |
  | RV1 | Opus | RR1, XT2, XT3, XT11, XS1 | statiolake/review-relay (`devhub/`) |
  | RV2 | Opus | RV1, XT4, XT6, XT7, XT8, XT9, XV1, XT10, XT12, XS2 | statiolake/review-relay (`devhub/`) |
  | RV3 | Sonnet | RV2, XT5, XT12 | statiolake/review-relay (`devhub/`) |
  | RV4 | Opus | RV3 | (this repository: the pin and the removal) |
  | XT13 | — (dropped, decision 26) | | |
  | XT14 | Opus | XT6 | |
  | XT15 | Opus | XT3, LS2 | |
  | XT16 | Sonnet | XT10, CW3 | |
  | XS3 | Sonnet | XS1, CW2 | |
  | XS4 | Sonnet | XS1, LS1 | |
  | LS14 | Opus | LS1, XT3 | |
  | LS15 | Opus | LS1, XN | |
  | LS16 | Opus | LS1, LS15 | |
  | CP1 | Opus | LS1, XM | |
  | CP2 | Sonnet | CP1, LS14, XT7, XT11, XS4 | statiolake/copilot.devhub (new) |
  | DK1 | Sonnet | RV4, XS3 | statiolake/docker.devhub (new) |
  | DK2 | Sonnet | DK1, XT7, XT10, XS2 | statiolake/docker.devhub | **As built** (`c425559`): `src/ui/{model,page,index}.ts`: one `listModel` with sections Running, Inactive, Resources; Compose projects are rows with their containers as children; keys `S s r B d D X p P` per row kind, `L` logs (also `<CR>`), `e` bash, `W` attach, `y` copy; pause and unpause only in the menu; menu entries disabled with the reason; toolbar Refresh `R` and Prune… `gp`; destructive actions through `ui.ask`; a busy row (no keys) while a command runs; poll while shown, reads never overlap and a read asked meanwhile is repeated; an unavailable daemon, a failed read and an action's failure are shown. Collapse is the renderer's (the part's `collapsed` is only its word on change). **Left**: Electron check of the page
  | DK3 | Sonnet | DK2, XT15, XT16 | statiolake/docker.devhub | **As built** (`ceaf455`, `16f1f84`): Logs are `docker logs --tail N -f` into a `listBuffer(…, { follow: true })` (one follow per container; ended by the container, a second Logs, `stopLogs` or the part: **the API has no close event for a list buffer**); Execute Bash is `terminal.run(docker exec -it … sh -c 'bash else sh')`; attach is `attachContainer` by Compose project/service else name, from the ui part; the README text for `docker-container.devhub` is `docs/docker-container-readme.md` there, for the master to paste and archive. **Left**: a Workspace's hosts start only with its Editor page (until RV4/PH1), so Logs need the Editor shown first and say so; the real-daemon checks listed in the README
  | PH1 | Sonnet | RV4 | statiolake/pahcer-ui (renamed from vscode-pahcer-ui) |
  | PH2 | Sonnet | PH1, XT7, XT8, XT10, XT15, XS1, XS2 | statiolake/pahcer-ui |
  | PH3 | Sonnet | PH2, XT14 | statiolake/pahcer-ui |
  | PH4 | Sonnet | PH2, XT14 | statiolake/pahcer-ui |
  | ST2 | Sonnet | LS4, LS10, CP1, XT7, RV2 | |
  | QA2 | a person or an agent with a Mac | everything above | |

```
FOUNDATION   XN  XD  CW1 ─→ CW2        X2  X3  XM  X5  X6     (all start at once; CW2 after CW1+XD)
             XN+XD+CW1 → X1 → X4
CONTAINERS   CW2 → CW3 CW4 CW5 CW8;  CW3 → CW7;  CW2+X4 → CW6
LSP          X1+X4+X5 → LS1 → LS2..LS5 LS10..LS12;  LS1 → LS6 → LS7 LS8 LS9;  X3 → LS13
EXTENSIONS   XT1 → XS1 XS2 XT2;  XT2+XS1+X1 → XT3 → XT4 XT5 XT6 XT10 XT11 XT12;  XT6 → XT7 XT8 XT9 → XV1
REVIEW       RR1 (from XT1) → RV1 → RV2 → RV3 → RV4, after the XT tasks above (the first extension, the API's proving ground)
EXT (REST)   by their Needs, taken up after RV: XT14 (XT6), XT15 (LS2), XT16 (CW3), XS3 (CW2), XS4 LS14 (LS1)
COPILOT      LS1+XM → CP1;  CP1+LS14+XS4 → CP2
RE-MADE      after RV4: DK1 → DK2 → DK3;  PH1 (the rename, the core) → PH2 → PH3 PH4
LAST         ST2, QA2
```

The container tasks come first among the runtimes because the toolchain
host (X1), and so LS1 and every `toolchain` part, run on a
`ToolchainRuntime`. X1 lands with the machine's identity toolchain (CW1),
and CW2's container toolchain then needs no change above the seam.

### Foundation

#### XN — Node on every machine (Opus)

- **Scope**: `Runtime.nodeProgram()` (`editor-extensions.md`, "Hosts and
  the one RPC"):
  - locally, Electron as Node (`ELECTRON_RUN_AS_NODE=1`);
  - on a host and in a container, a delivered Node at
    `~/.devhub-server/node/<v>`, the tools release carrying it as it
    carries rg.

  Find, and record in `bundled-binaries.md`, a Node build that starts on
  the baseline CPU (`check_baseline_cpu.py`), on glibc and musl alike
  (upstream's builds, unofficial-builds' musl, or one built in the tools
  release). Spike Node's permission model (`--permission`,
  `--allow-fs-read/-write`, `--allow-child-process`, `--allow-net`) under
  Electron 43's Node and the delivered one, and write the results into
  `editor-extensions.md` "Permissions".

- **Files**: `main/runtime/{runtime,local,remoteShellRuntime,ssh,bundledTool,toolDelivery}.ts`, `product.json`, the tools workflow, `scripts/check_baseline_cpu.py`, `docs/{bundled-binaries,remote-ssh}.md`.
- **Tests**: the delivery on the local runtime and a fake host (as
  `bundledRg.test.ts`); `ci.yml`'s `baseline-cpu` starting the delivered
  Node on both architectures; a permission-model probe script run under
  both Nodes.
- **Depends**: none.
- **Decision 13** (`editor-extensions.md`, now "A page is a pane") replaced the `side` chord (`pageChords`/`pageChordProblem`, `ChordLayout.pages`, `InstallEnvironment.chords`, the router's `page` decision) by the command `show_page:<owner/repo>` the person binds, made `editor` placement an Editor extension's only (`"editor": true`), and gave `q` to the page. **As built**: `Runtime.nodeProgram(): Promise<NodeProgram>` (`runtime.ts`,
  `TmuxProgram`'s shape: `{ kind: "resolved", path, environment }` or
  `{ kind: "unavailable", reason }`). `LocalRuntime` answers
  `process.execPath` with `{ ELECTRON_RUN_AS_NODE: "1" }` (Electron 43.7.7's
  Node 24.21.0; packaging flips no fuse, so RunAsNode is on);
  `RemoteShellRuntime` installs the delivered Node as it installs rg
  (`~/.devhub-server/node/<version>/bin/node`, environment `{}`), cached,
  asked again after an unavailable answer. `HostTool` gains `"node"`;
  `SshRuntimeOptions.node` and `RuntimeProfile.node` carry the delivery
  (`appController`: `hostToolDelivery("node")`), so every `Runtime` fake
  gains `nodeProgram`. The unpack of any host tool now has the install's
  10-minute deadline (Node's tarball is ~58 MB). Node 24.22.3 is pinned from
  nodejs.org for linux-x64 and linux-arm64 only (`nodeVersion`,
  `nodeDownloadUrls`, `nodeDownloadSha256`), fetched by `build:binaries` as an
  upstream tool beside rg into `out/host-tools` (nothing unpacked here; the
  app grows by ~116 MB); the smoke test requires it. That build needs
  glibc ≥ 2.28 and libstdc++. **Extended (XN2)**: the host is asked its C
  library (`runtime/nodeBuild.ts`, `HOST_LIBC_PROBE`: `getconf
GNU_LIBC_VERSION`, `ldd --version`, the musl loader) and given
  nodejs.org's build from glibc 2.28, unofficial-builds'
  `linux-x64-glibc-217` from glibc 2.17 (none exists for arm64: unavailable,
  saying so), or unofficial-builds' `linux-<arch>-musl` from musl 1.2.3,
  composed by `fetch-binaries.mjs` with Alpine 3.21's `libstdc++`/`libgcc_s`
  in its `lib/` (`nodeMuslLibraries`, sha256-pinned) and run with
  `LD_LIBRARY_PATH` there (`NodeProgram.environment`; the interface is
  unchanged). Each installs into `node/<version><suffix>`
  (`-glibc-217`, `-musl`). The manifest keys node by build; the smoke test
  requires all five; the app grows by ~305 MB in all. **Revised**: on x64
  glibc every host from 2.17 is given the glibc-217 build and nodejs.org's
  `linux-x64` is dropped (it ran on every x64 glibc host tested, links
  libstdc++ in, and saves ~58 MB: four builds, ~247 MB); arm64 glibc keeps
  nodejs.org's `linux-arm64`. Checked on Debian
  10/12, Ubuntu 18.04, CentOS 7 and Alpine 3.12–3.22 (table in
  `bundled-binaries.md`). `--disasm` cannot
  hold Node (138,429 runtime-dispatched AVX instructions in upstream's x64
  build); it is held to the start check. The permission spike
  (`apps/desktop/scripts/node-permission-probe.mjs`; `runtime/nodeProgram.test.ts`
  holds its answers under Electron's Node and, on linux-x64, the delivered
  one; `ci.yml`'s `baseline-cpu` prints them on both architectures but
  asserts nothing; the arm64 Node was only started, on `cortex-a53`, and
  the probe under Electron on macOS has not run: CI's workflow is disabled
  on the repository): both Nodes agree;
  there is no `--allow-net` (fatal, exit 9) and the network is open under
  `--permission`; Workers are denied without `--allow-worker`; a symlink
  out of a granted directory is followed; a Node started under
  `--allow-child-process` inherits the model, other programs do not.
  `editor-extensions.md` "Permissions" and the manifest notes are updated
  (`node.worker`, `net` shown not enforced). For X1 and CW2: start a host
  as `nodeProgram().path` with its `environment` added; never pass
  `--allow-net`.

#### XD — A duplex stream on the Runtime (Opus)

- **Scope**: `StreamRequest.from?: StreamSource`, a port written to the
  program's stdin, its close closing stdin. The process host carries both
  ways, and main never touches the bytes. A framing link (a 4-byte
  length, then JSON, with a port number) turns one remote stdin and
  stdout into several ports.
- **Files**: `main/runtime/{runtime,byteStream,remoteShellRuntime,local}.ts`, `main/terminal/streamRun.ts`, `main/processHost/*`, `src/ipc/frames.ts` (the framing, pure).
- **Tests**: the runtime contract suite gains a duplex echo (local, the
  fake ssh); EOF reaching the far program when the source closes; frames
  split and joined at every byte boundary.
- **Depends**: none.
- **As built** (`editor-extensions.md`, "The duplex stream", as built):
  - `runtime.ts`: `StreamRequest` is the base and one of two ends: `to?`
    and `from?: StreamSource`, or `link: StreamLinkPorts` (numbered
    `LinkPort`s, both ways). `ToolchainRuntime` needed no change:
    `spawnStream` was already in its `Pick`.
  - `byteStream.ts`: `openByteStream(prepare, cancel, ends: StreamEnds)`
    and `streamEnds(request)`; ends never handed to a child are closed.
    A `broken` fault is `PortFailure("failed")`; a `cut-off` one yields to
    the refusal and to the caller's stop.
  - `terminal/streamRun.ts`: `StreamSource`, `StreamEnds`,
    `StreamRunner.open(spawn, ends)`, `StreamExit` `closed`'s `fault?:
StreamFault` (`broken` | `cut-off`); stdin written
    only through a guard (no write after its end; EPIPE is the program's
    and its ending says it). `terminal/streamLink.ts`: the link.
  - `processHost/protocol.ts`: the `stream` message's `ports:
StreamPorts` (a sink's and a source's index, or a link's numbers in
    transfer order), with `streamTransferOf`/`streamEndsOf`.
  - `src/ipc/frames.ts`: `encodeLinkFrame`, `LinkFrameReader`,
    `LINK_FRAME_MAX_BYTES`.
  - `agentEngine/brokeredRuntime.ts` refuses `from` and `link`.
  - Through a host's hub, stdin and its end ride the hub's own `stdin`
    and `stdinEnd` frames (tested against a real hub).
  - X1: a remote host is `spawnStream({ argv: [node, host.js, …], link })`;
    the host program reads `ipc/frames.ts` on its own stdin and stdout.

#### CW1 — The toolchain seam and the container attachment (Opus)

- **Scope**: `ToolchainRuntime` (the `Pick` of
  `container-workspaces.md`, "The toolchain runtime") with `paths:
PathMap`. The machine's runtime is a toolchain with the identity map,
  and the registry has `toolchainFor(workspace)`. `PathMap` comes from
  `docker inspect` `Mounts`, pure, mapping by the longest prefix both ways
  and refusing what maps nowhere. `Workspace.container?:
ContainerAttachment` goes in `model/domain.ts`, with the state-file
  version bump and its decoder, and `FileRef` (`{ on: "machine" |
"toolchain", path }`) goes in the Editor bridge's wire types.
- **Files**: `main/runtime/{runtime,registry,pathMap}.ts`, `model/{domain,persistence}.ts`, `ipc/contract.ts`.
- **Tests**: `PathMap` tables (nested mounts, a file mount, no match);
  persistence round trip and the older-version refusal; the registry
  giving the machine's runtime when nothing is attached.
- **Depends**: none.
- **As built** (`container-workspaces.md`, each "as built"):
  - `runtime.ts`: `ToolchainRuntime` (the `Pick`, with its own `id:
ToolchainId` and `reading(): ToolchainReading`), `ToolchainId` (`RuntimeId`
    or `container:<docker id>@<machine id>`, made by
    `containerToolchainId`), and `Runtime.paths` (always
    `IDENTITY_PATH_MAP`), so a machine's runtime is a toolchain as it stands.
    `nodeProgram` is not in the `Pick` yet: XN adds it to `Runtime` and to
    the `Pick`.
  - `registry.ts`: `toolchainFor({ location, container? }):
Promise<ToolchainRuntime>`, the machine's runtime itself when nothing is
    attached, a rejection for a container until CW2 replaces that arm.
  - `pathMap.ts`: `PathMap`, `IDENTITY_PATH_MAP`, `pathMapFromMounts`,
    `mountsFromInspect`. A path maps only if it maps back; only binds map;
    CW2 canonicalises `Source` on the machine first.
  - `domain.ts`: `ContainerRef`, `ContainerAttachment`,
    `containerAttachment()` (`INVALID_CONTAINER`), `Workspace.container` and
    `setContainer`; the snapshot's `container`.
  - `persistence.ts`: state version 14, `workspaces[].container` in snake
    case.
  - `contract.ts`: `FileRef`, a type only; no bridge method takes it yet
    (CW6).

#### CW2 — The container toolchain (Opus)

- **Scope**: `ContainerToolchain`, composed on the machine runtime. Its
  `exec`, `spawnStream` (XD's duplex), environment and home, files over
  `exec`, `resolveProgram` and `nodeProgram` (XN's delivery into the
  container) all go through `docker exec`. It finds the container by its
  ref (two matches refused), resolves the user, is bound to one id
  (another id refuses everything on the old one), runs `docker start`
  when stopped, and says Docker's own words when the daemon is down.
- **Files**: `main/runtime/container.ts`, `main/runtime/registry.ts`.
- **Tests**: against a `docker` that is a script (as the old
  `45714482`), on the local runtime and over the fake ssh: exec, a duplex
  stream, a file written keeping its mode, a missing program, a rebuilt
  container (new id), a stopped one started, two matches refused.
- **Depends**: CW1, XD.
- **As built** (`container-workspaces.md`, "The toolchain runtime", as
  built by CW2):
  - `container.ts`: `ContainerToolchain` (a `RemoteShellRuntime` composed on
    a `ContainerMachine`), `ContainerToolchains` (the cache by machine,
    folder, ref and user), and the pure readers `containerFilters`,
    `parseContainerList`, `parseInspectedContainer`, `dockerRefusal`,
    `devContainerMetadata`, `withRemoteEnv`, `nodeLibcRefusal` (XS3 moves the
    `docker` parsing into `std/docker` and imports it back).
  - `registry.ts`: `toolchainFor` with a container answers
    `ContainerToolchains.toolchainFor`; `disposeRuntime` and
    `forgetRuntimeProfile` let go of them.
  - Interface changes: `LocalRuntime.commandLaunch(argv)`;
    `RemoteShellRuntime.id`/`reading()` are `ToolchainId`/`ToolchainReading`
    (`SshRuntime` unchanged). The fake ssh moved to `runtime/fakeSsh.fixture.ts`.
  - The prompt asked for rg, tmux and bash delivered into the container as
    onto a host: they come with the base class and were checked live, but
    are not on `ToolchainRuntime` (no caller yet).
  - For CW3–CW8: `ContainerToolchain.containerId`, `containerName`, `user`,
    `started`; `resumed()` and `reconnect()`; `superseded`. A gone container
    is a `PortFailure("unavailable")` whose detail says "gone".

#### CW3 — Attach and detach a container (Sonnet)

- **Scope**: `DevHub: Attach Container…` and `DevHub: Detach Container`
  (palette only), and the row menu's Attach Container… / Detach Container.
- **Files**: `main/shell/containers.ts` (listing, mount filter, ref,
  `verifiedAttachment`), `main/shell/appController.ts`, `model/commands.ts`,
  `main/shell/chords.ts`, `main/shell/keyboard.ts`,
  `shell/components/sidebar/rowMenu.ts`.
- **Tests**: `main/shell/containers.test.ts` over a `docker` that is a
  script: the mount filter (exact, ancestor, symlinked, none), the marked
  attached one, the ref (Compose only when sole), a daemon down and a
  container gone between `ps` and `inspect` said, never an empty pick;
  chords, row menu, wire and model tests.
- **Depends**: CW2.
- **As built** (`container-workspaces.md`, "Attaching and creating"):
  - Model: intent `set_workspace_container { workspaceId, container? }`
    (absent detaches), `AppModel.setWorkspaceContainer`; the wire is read
    through `containerAttachment` (a non-string field is refused, since
    its patterns would take `undefined` as a name). `WorkspaceWire.container`
    carries the attachment.
  - `DevHub: Attach Container…` lists `docker ps` (running ones) on the
    Workspace's machine in the quick pick: one `ps`, one `inspect` of all.
    Attachable is `pathMapFromMounts(canonicalMounts).toToolchain(folder)`:
    the folder or an ancestor bind-mounted. Others are listed disabled with
    `mounts nothing of ~/src/app`. Docker failures are published as
    `container_unavailable` with the machine named.
  - The ref is the Compose service when the container is the only one with
    those labels (`ps --all`), else its name; a dev container is not offered
    as `devcontainer` (CW7 makes those).
  - Interface changes: `QuickPickRowWire.unavailable`;
    `ContainerToolchains.docker(machine)` and `registry.dockerFor(location)`;
    IPC `attachContainer(workspaceId)` (row menu); `AppController.chooseWorkspaceContainer`
    and `attachContainerRef(workspaceId, ref)`.
  - For XT16: `attachContainerRef` runs the same `verifiedAttachment` as
    the pick (found, and refused when it mounts nothing of the folder), then
    raises the intent. The optional `folder` argument of
    `workspace.attachContainer` is not supported yet: it always attaches the
    Workspace's own folder.
  - For CW4-CW8 and XT16: changing the attachment does not tear down a
    toolchain already open on the old one (a language server, an extension
    host part); `toolchainFor` answers the new container from its next call.
  - The Sidebar row draws no container fact yet; the attached one is marked
    in the pick (`attached`).

#### CW4 — Container terminal (Sonnet)

- **Scope**: `DevHub: Open Container Terminal` (palette only, offered on a
  Workspace with a container) and the Editor's `:terminal`.
- **Files**: `main/shell/containers.ts` (`containerTerminalArgv`,
  `containerTerminalWindow`), `main/terminal/tmux.ts`
  (`openWorkspaceWindow`), `main/shell/appController.ts`
  (`openContainerTerminal`), `model/commands.ts`, `main/shell/chords.ts`,
  `main/shell/keyboard.ts`, `main/editorHost/editorHost.ts`,
  `core/ex/commands/terminal.ts`.
- **Tests**: `containers.test.ts` (the argv for this Mac and a host, no user,
  the shell script over a fake `getent`, the window of an attached container
  over a fake docker, refused for a non-container); `terminal.test.ts` (the
  host asked once and waited for, no container is `E: DevHub: …`, no
  argument is E488); the chord. The tmux `new-window` form was run against a
  real tmux by hand; there is no harness that builds a `TmuxTerminalRuntime`.
- **Depends**: CW2.
- **As built** (`container-workspaces.md`, "Both shells"):
  - Interface changes: `TmuxTerminalRuntime.openWorkspaceWindow(target,
{ name, argv, cwd? })`; `TerminalHost` and `ExContext.terminal`
    (`openInContainer(): Promise<void>`, `CreateEngine.terminal`); the
    editor bridge `openContainerTerminal(): Promise<OpenTerminalOutcomeWire>`
    (`CHANNELS.openContainerTerminal`, `EditorHostPorts.openContainerTerminal`);
    command `open_container_terminal`, chord effect `open-container-terminal`,
    `KeyboardHost.openContainerTerminal`.
  - `TmuxTerminalRuntime.openWorkspaceWindow` takes `env` (`new-window -e`);
    `containerTerminalWindow` takes the machine's `environment` and returns
    the `DOCKER_*` ones as `env`.
  - For CW5-CW8: the container's `ToolchainRuntime` is a
    `ContainerToolchain` (`instanceof`) when one is attached; the window
    needs `containerId`, `user` and `paths`, nothing else.

#### CW8 — `devhub toolchain -- <cmd>` (Sonnet)

- **Scope**: the Go command and the app's side of the socket run a command in
  a Workspace's toolchain for an Agent that stays on the machine.
- **Files**: `cli/toolchain.go`, `cli/args.go`, `cli/devhub.go`,
  `main/cli/protocol.ts`, `main/cli/controlServer.ts`,
  `main/cli/toolchainRun.ts`, `main/shell/appController.ts`
  (`toolchainFromCli`), the process host's stream ports, the `devhub-terminal`
  skill text.
- **Depends**: CW2.
- **As built** (`devhub-cli.md`, "Streaming: `devhub toolchain`"):
  - Request `{"kind":"toolchain","argv":[…],"cwd","machine","origin"}`; the
    connection then carries frames both ways (stdout and stderr as two,
    stdin to its end, a final `{"ok":true,"code"}` or `{"ok":false,"message"}`).
  - The Workspace is the one containing `cwd` on `machine` (the ancestor walk
    a file uses); outside every Workspace is refused. `cwd` is mapped by
    `toolchain.paths.toToolchain`; a directory the container does not see is
    refused. With no container the toolchain is the machine.
  - argv is run unchanged by `spawnStream`: no shell, nothing joined. The
    caller's environment is not sent; the command runs in
    `toolchain.environment()`.
  - **Interface change (core)**: `StreamRequest.errTo` / `StreamEnds.errSink`,
    a sink for every chunk of stderr, then `null` (the 16 KiB tail in `ended`
    is unchanged). It rides the process host's ports as a third index
    (`StreamPorts.errSink`). Every machine builds its ends through
    `streamEnds(request)`, so one change reaches local, ssh and container.
  - `ControlHandlers.toolchain(request, connection)` and `ToolchainConnection`
    (`send`, `onInput`, `onClose`); `runToolchain` and `toolchainTargetFor`
    in `main/cli/toolchainRun.ts`, with `MessageChannelMain` injected for tests.
  - A command that goes away (connection closed) kills the program.
  - Exit: the code; a signal is 128+n; a program that cannot start, a
    gone container and a refusal are `{"ok":false}` and exit 1. A user program
    exiting 127 is its own 127.
  - For the next rows: no back-pressure on output frames (a command that
    outruns the socket is buffered in main); `:!` (CW5) on a local machine
    passes no `env` to `exec`, where this passes `toolchain.environment()`.

#### CW7 — Reopen in Container from `devcontainer.json` (Opus)

- **Scope, files, tests**: the Containers table's row.
- **As built** (`container-workspaces.md`, "Attaching and creating", "As
  built (CW7)"):
  - `main/runtime/devcontainer.ts`: `devContainerConfigsIn`,
    `reopenInContainer(request)` (found / started / built after
    `confirmBuild`, or `declined`), `applyShutdownAction`,
    `shutdownActionOf`, `parseUpOutcome`, `parseReadConfiguration`.
    `main/runtime/worktreeMount.ts` (restored; `writeWorktreeFiles` replaces
    the shell-command writers) and `main/runtime/buildLog.ts`
    (`containerBuildLogPath(userData, { machine, folder, configFile })`).
  - Command `reopen_in_container` (`Reopen in Container`, palette only),
    chord effect `reopen-in-container`, `KeyboardHost.reopenInContainer`,
    `AppController.reopenWorkspaceInContainer`.
  - Interface changes: `findContainer` (none is `undefined`) beside
    `locateContainer`; `DevContainerMetadata.shutdownAction`;
    `ContainerToolchains.onStarted` and `registry.onContainerStarted`
    (`ContainerStarted`), with which the app writes `startedId` when opening
    a toolchain started its container; `verifiedAttachment`'s `startedId`
    (kept only for the container found); `ContainerChoice.devcontainer` and
    `refFor`'s dev container ref; `sameContainerRef` exported from
    `model/domain.ts`.
  - For the next rows: `shutdownAction` runs at the end of a Workspace's
    close (never for a container another open Workspace uses), not at
    detach or quit. No Docker daemon or CLI was reachable here, so the
    bring-up is tested over scripts only.

#### X1 — The host program, its roles and the port mesh (Opus)

- **Scope**: `apps/desktop/src/extensionHost/`, one build entry
  (`out/extension-host/host.js`), run with its roles (`--ui`,
  `--machine`, `--toolchain`). It is delivered to hosts and containers by
  digest. Main starts the UI host (a utility process) and each Workspace's
  machine host and toolchain host: one process for both when there is no
  container, through `nodeProgram` and `spawnStream` on every place. Main
  makes the port mesh of "Hosts and the one RPC", bridged by the process
  host for remote ends. Also:
  - JSON-RPC over `src/ipc/extensionHost.ts`;
  - lifecycle (start on demand, end with the page, EOF on a drop, restart
    on `resumed`, 5 restarts in 3 minutes, `:restart`);
  - `host/*` status and logs;
  - a purity test (no `electron`, no `main/`);
  - `process-model.md`'s table.
- **Files**: `src/extensionHost/*`, `src/ipc/extensionHost.ts`, `main/extensionHosts/*`, `scripts/build-extension-host.mjs`, `docs/process-model.md`.
- **Tests**: a host per role on the local runtime and over the fake ssh;
  a message through every pair of the mesh; a drop and the restart; the
  restart limit; purity.
- **Depends**: XN, XD, CW1 (CW2 adds the container case with no change
  here).
- **As built** (`editor-extensions.md`, "Hosts and the one RPC", as built
  (X1)):
  - `src/extensionHost/{entry,args,host,stdioLink}.ts`, bundled to
    `out/extension-host/host.js` as CommonJS with a `"commonjs"`
    `package.json` beside it (`scripts/build-extension-host.mjs`,
    `build:extension-host` in `build`; `package-nightly.py` requires it);
    typechecked by `tsconfig.extensionHost.json` (in `typecheck`);
    `purity.test.ts`.
  - `src/ipc/extensionHost.ts`: `HostRole`, `HostPeer`, `HOST_LINK_PORTS`
    (0 main, 1 page, 2 ui), `UiHostConnect`, JSON-RPC 2.0's types,
    `RpcMethods`/`RpcNotifications` (later rows add their methods there),
    `RpcChannel`, `channelOfPort`, `RpcPeer`, `RpcError`, the `host/*`
    methods (`hello`, `log`, `ping`, `status`), `ExtensionHostEndWire`,
    `ExtensionHostStateWire`, `EXTENSION_HOST_PORT_MESSAGE`.
  - `main/extensionHosts/{hosts,restarts,delivery,electron}.ts`:
    `ExtensionHosts` (`attachPage`, `detachPage`, `reconnect`,
    `resumed`, `readings`, `uiStatus`, `workspaceStatus`, `dispose`),
    wired in `appController` (constructed beside `EditorHost`, its two
    requests installed with the Editor's, `resumed()` on wake, `dispose()`
    on shutdown).
  - **For X4** (`contract.ts`, `preload/editor.ts`): `EditorBridge` gains
    `startExtensionHosts()` (the page started: its hosts end and new ones
    start), `reconnectExtensionHosts()` (the next request after a drop) and
    `onExtensionHostState(listener)`; each end of the page's arrives as a
    window message `{ type: EXTENSION_HOST_PORT_MESSAGE, end }` with the
    port in `event.ports[0]`, a newer `generation` replacing the page's end
    for that peer. Nothing calls `startExtensionHosts` yet: the hosts start
    once X4's page asks.
  - Departures from the design, both from a link's ports being fixed when
    it starts: the UI host starts with the first Workspace's hosts (not
    the first part), and a UI host started again starts every Workspace's
    hosts again (not charged to their rule). A host that could not be
    started (Node unavailable, the write refused, `toolchainFor` refusing a
    container until CW2) is `disconnected`, retried as a drop is.
  - Tests: `rpc.test.ts` (a direct port and a link), `stdioLink.test.ts`,
    `hosts.test.ts` (the lifecycle on fakes: roles and places, a death
    restarted then down, an old death forgotten, a drop and the wake, page
    gone or restarted, the UI host restarted and down),
    `hosts.real.test.ts` (`waiting`: the bundle on `LocalRuntime`, over the
    fake ssh with Node and the program delivered, and a machine here with
    its toolchain over ssh; every pair of the mesh; a killed host restarted
    with a new page end; EOF ending it with the page), and
    `test/extensionHost/` under Electron (`test:pty`): XD's close ordering
    (recorded under "The duplex stream"), and the mesh with the real
    utility-process UI host, killed and made again.
  - Left: no stdout backpressure in the host (`process.stdout.write` is not
    awaited; fine for `host/*`, to revisit with LS1's volumes); the
    container case is CW2's `toolchainFor` arm, nothing here changes.

#### X2 — Async results in the engine (Opus)

- **Scope**: `ChangeContext.awaitResult` and `MotionResult.defer` by the
  rule of `editor-extensions.md` "Async results":
  - held keys, and dropped ones said on a failure;
  - `<C-c>`, deadlines and their messages, stale answers refused;
  - the undo step joined;
  - `.`, macros and fed keys suspending and resuming;
  - the ex-line rule.

  `Pending` and the busy message go to the status bar.

- **Files**: `core/{context,execute,engine,change,repeat}.ts`, `core/testing/*` (a fake `Pending` the harness settles).
- **Tests**: a waiting command with keys typed meanwhile; `<C-c>`; a
  deadline; a stale answer; `qa=jq2@a` resuming twice; `.` of a waiting
  `=`; `:g/x/normal …` refusing; a deferred motion's jump into another
  buffer; no `defer` after an operator.
- **Depends**: none.
- **As built** (`editor-extensions.md` "Async results"):
  - `core/pending.ts` is new and X2's: `Pending<T>` with `server` beside
    `what` (the messages name both; X3's `languageFeatures.ts` imports it
    rather than declaring its own), `DEADLINE_MS`, `BUSY_AFTER_MS`,
    `allPending`, `JumpLocation` (what `MotionResult.defer` resolves to;
    `file` is `FileRef` structurally, as the core cannot import the wire
    types) and `Clock`.
  - `ChangeContext.awaitResult(pending, then, { deadlineMs }): boolean`,
    `then: (ctx: ExContext, value) => void`, as `ask`'s answer is.
    `MotionResult.defer?: Pending<JumpLocation>`.
  - The engine has one `Wait` (`EngineShared.wait`, one at a time,
    editor-wide) for the shell's (`suspendForShell`, unchanged behaviour)
    and a result's (`EngineCore.suspendForResult`), and one undo hold for
    a question and a result. `EngineCore` gains `suspendForResult`,
    `suspended`, `withdrawWait`, `takeHeld`; `Engine` gains `waitingFor`
    (the status bar), `abandon()` (the page calls it when it disposes an
    engine) and `interrupt()` for either wait. `EngineOptions` and
    `CreateEngine` take `clock` and `wake` (how a later answer enters the
    engine: the page wraps it in `controller.run`). `CANNOT_WAIT` is
    exported from `engine.ts`.
  - Fed keys after a waiting command (a macro's rest, `2@a`'s second
    feed, the `i_CTRL-O` keys) go into the wait's `rest` and are fed after
    `then`, ahead of the held keys; `ctx.runEx` while a command waits is
    fed as typed keys alike, and `ctx.repeatLast` refuses.
  - The page: keys and commits go to the waiting engine page-wide (it
    drops or holds them itself); `StatusBar.waiting` and its spinning
    item; `PAGE_CLOCK`. Held keys the current window cannot take after
    the answer (`gd` into a file still being read) come back through
    `Engine.leftHeld()`, and the page's `wake` gives them as typed, where
    F10 holds them until the read is done.
  - Gaps: `takeHeld` replays a held command line through the reducer, so
    held keys that leave the line open lose the caret position (it opens
    at the end). Container files (`on: "toolchain"`) are refused until
    their buffers exist (CW). `MotionResult.defer` from a motion in
    insert mode's `i_CTRL-O` is not special-cased.

#### X3 — `LanguageFeatures`, language facts, the insert ports (Opus)

- **Scope**: `core/languageFeatures.ts`: the port and its answer types,
  with `FileRef` locations. `CommandContext.language`, from
  `monaco/languageConfig.ts`, the one file of the internal language
  configuration (`viewFolding.ts` moves its use there). `'filetype'`.
  `InsertContext.inline` and `.menu` (the types and the page's empty
  implementations), with `insert/basic.ts`'s `<Tab>` and A6's `<C-y>`
  and `<C-e>` consulting them. Each LSP key gets an entry that says `E: no
language server …` until its task lands. Correct editor.md's claim.
- **Files**: `core/{languageFeatures,context,execute}.ts`, `core/options/filetype.ts`, `insert/{basic,keys}.ts`, `monaco/{languageConfig,viewFolding}.ts`, `page/controller.ts`, `core/testing/*`.
- **Tests**: `ctx.language` per language; `:set ft`; `<Tab>`, `<C-y>` and
  `<C-e>` with the ports shown and hidden; the fake port in the harness.
- **Depends**: none.
- **As built** (`editor-extensions.md` "Into the core", each "As built"):
  - `CommandContext` gains `language` (`Language`) and `features`
    (`LanguageFeatures`); `InsertContext` gains `inline` and `menu`. All
    four come from one `createEngine` field, `language: LanguagePorts`
    (`{ languages?, features?, inline?, menu? }`, `execute.ts`), each with
    an empty default (`noLanguageFeatures`, `noInlineSuggestions`,
    `noCompletionMenu`, the id alone). `inline` and `menu` read as hidden
    while keys are fed or `.` replays.
  - `core/languageFeatures.ts` holds the port, the answers (one
    `Requests` map gives `RequestAt` and `Answer`), `FileRef`, `Location`,
    `WorkspaceEdit`, `Pending` (re-exported from X2's `core/pending.ts`
    at the merge: one type, with `server` beside `what`; the fake port
    answers `what` as the feature's name), the two insert ports, and
    `notYet` / `noLanguageServer` for the keys' messages.
  - `'filetype'` (`core/options/filetype.ts`, default `plaintext`) is
    bound to the model by a new `OptionStore.bind` (not in the Files list:
    the minimal change for a settable option the page owns). Unknown names
    are refused (Monaco would take `plaintext`), aliases resolve, a reload
    keeps it.
  - `monaco/languageConfig.ts` is the one reader of Monaco's language
    configuration (`foldingRules`, `languageFacts`, `filetypeBinding`);
    `load.ts`'s `foldingInternals` keeps only `computeRanges`, and
    `languageInternals` is the service. The facts of a language whose
    configuration has not loaded yet (lazy, per language) are its id alone.
  - O4's `gq` leader is `ctx.language.lineComment` when there is one, else
    the old list (done here, not in LS13).
  - The LSP keys are stub entries in their tasks' files under the ids
    those tasks keep (listed in `editor-extensions.md`, "`LanguageFeatures`"):
    a task replaces the entry's body.
  - The page passes the languages, the hidden ghost text and the hidden
    menu; no `features` until X4. `page/probe.ts` gains `language()`.
  - editor.md's "Later" section was already corrected before this task.
  - Gaps: accepted text in the insert log (a replayed `<Tab>` is a tab)
    is LS10's and CP1's; `workspace/executeCommand` is not on the port
    (LS8 adds it).

#### XM — Monaco's features for phase 2, spiked (Opus)

- **Scope**: load `features/suggest`, `features/inlineCompletions`, the
  semantic tokens provider path and model markers in `monaco/load.ts`,
  with options that bring no keys or widgets of their own. Measure
  whether the suggest widget, driven only by `editor.trigger` commands,
  causes trouble: the theme, the mouse, N cursors, IME, undo stops, and
  insert-mode cursor authority. Write the verdict into
  `editor-extensions.md` (decision 6: Monaco's widget, or E7's
  `CompletionMenu`).
- **Files**: `monaco/{load,options}.ts`, `test/editor/*`.
- **Tests (Electron)**: F0's no-leak list with the features loaded; the
  widget opened, moved and accepted by commands; ghost text shown and
  accepted by commands; markers drawn in the theme's roles.
- **Depends**: none.
- **As built** (`editor-extensions.md`, "Completion: Monaco's widget,
  spiked", which has the measurements):
  - **Verdict: Monaco's suggest widget**, driven by commands. LS10 builds
    `CompletionMenu` over it; what LS10 must add is listed there (the
    accepted text in the insert log, the mouse routed through the engine,
    a cancel on leaving insert mode).
  - `load.ts` imports `suggestController.js` and `documentSemanticTokens.js`
    directly (0.58's `features/suggest` has no widget and
    `features/semanticTokens` no full-document path), and
    `features/inlineCompletions` and `features/semanticTokens`.
    `options.ts` turns off every way they start by themselves, and turns on
    `renderValidationDecorations` (squiggles while `readOnly`) and semantic
    highlighting.
  - Outside the Files list, minimal: `model/themes/monacoTheme.ts` gives
    Monaco `editorError`/`editorWarning.foreground`, `editorSuggestWidget.*`,
    `editorWidget.*`, `list.hoverBackground` and `editorGhostText.foreground`
    (the widget in the command-line menu's colours). `page/probeFeatures.ts`
    (spread into `page/probe.ts`) has the fake providers (completion, inline,
    semantic tokens, markers), `command(id)` run inside an engine call, and
    readers of what is drawn; LS2, LS10, LS12 and CP1 can drive their
    Electron tests with it.
  - Inside an insert, undo stays Monaco's typing stops (editor.md "Undo"):
    an item followed by typing is two `u`, as `x<CR>y` is. A prefix typed
    and then an item is two `u` by `acceptSelectedSuggestion` and one
    without its stops, so LS10 accepts through `_insertSuggestion`.
  - The labels are in the editor's monospace as Monaco draws them; one
    rule puts them in the UI font without clipping (LS10 adds it).
  - `monaco/jsdom.testing.ts` (`monacoUnderJsdom`): the first model now
    starts the theme service, which reads `CSS.escape` and `matchMedia`,
    so every jsdom test that makes a Monaco model calls it.
    `buffer.test.ts` does, and `view.test.ts` (another row's) uses it
    instead of its own copy.
  - The click test asserts today's hazard (a click on a row accepts it
    outside the engine). LS10 flips it.

#### X4 — The page's client of the hosts (Opus)

- **Scope**: the Editor page's half of the mesh. `doc/*` sync from each
  buffer's `ContentChange`, versions kept, sent to the host whose servers
  take the language: toolchain, machine for a `machine` part's server, or
  the UI host for a `ui` part's (LS14).
  Large-file and `list`/`page` buffers are left out. `LanguageFeatures`
  over the hosts, merging both providers. The status bar's language item
  shows the servers' state, and the page shows hosts disconnected.
- **Files**: `page/hosts.ts`, `page/languageFeatures.ts`, `page/controller.ts`, `page/Chrome.tsx`.
- **Tests**: vitest over a fake channel (open, incremental changes in
  order, close, reopen after a host restart); Electron: a fake server
  host answering `provides`.
- **Depends**: X1, X3.
- **As built**: `editor-extensions.md`, "Hosts and the one RPC". The page asks
  for its hosts when it loads and feeds `doc/*` (a new id per open, its
  own growing version, Monaco's positions) to every host with a server for the buffer's
  language; `lsp/servers`/`serversChanged`, `lsp/provides`,
  `lsp/diagnostics`, `lsp/request`/`cancel` are the host's side to fill
  (LS1: until then the host answers `lsp/servers` with none). Requests are
  merged by `hosts.ts`'s `MERGE`. Files beyond the row: `ipc/extensionHost.ts`
  (the rows), `extensionHost/host.ts` (`lsp/servers`), `page/main.tsx`,
  `page/frames.ts`, `page/editor.css`, and the Editor test's preload and
  fake host. Tests: `page/hosts.test.ts` (real models' batches, undo, redo
  and line ends against a fake host that applies them; close, reopen,
  retext; a dropped host asked for again and its documents reopened;
  merging, failing, cancelling; diagnostics; the status), and the Electron
  case "X4: …" (a fake host's server taking Rust, `K` changing its error,
  the status bar, an edit and a write reaching it, a drop and the reopen).

#### X5 — Settings for servers and extensions (Sonnet)

- **Scope**: `[editor.language_servers.<name>]` (`command`, `languages`,
  `root_markers`, `settings`, `init_options`) and `[extensions."o/r"]`
  (`version`, `enabled`, `settings`, `secrets`) in `model/config.ts`, with
  diagnostics. Their rows in the settings window, as the file has them.
- **Files**: `model/config.ts`, `model/config.test.ts`, the settings window's files.
- **Tests**: valid tables; each error's diagnostic; round trip.
- **As built** (`editor-extensions.md` "Configuration", "Settings"):
  `Config.editor.languageServers` (name → `LanguageServerConfig`:
  `command`, `languages`, `rootMarkers`, `settings`, `initOptions`) and
  `Config.extensions` (`"owner/repo"` → `ExtensionConfig`: `version`,
  `enabled` default true, `settings`, `secrets`, `hosts`) in
  `model/config.ts`; both are in file order and absent from the file when
  empty. `settings`, `init_options` and an extension's `settings` are
  `SettingTable`s (TOML values without dates), handed on unread: main
  checks them against the manifest. `hosts` is in the shape too, since the
  design puts it in the same table (host → capability names; main checks
  each against the manifest). Diagnostics: `missing_required_field`
  (`command`, `languages`, `version`), `invalid_type`, `unknown_key`, and
  the new `invalid_language_server` (a name outside letters, digits,
  `.` `_` `-`; empty `command`, program or `languages`; an empty root
  marker) and `invalid_extension` (a name that is not `owner/repo`; an
  empty or spaced `version`; a `secrets` value that is not a secret name;
  an empty host or capability), each with the field's path. Wire:
  `SettingsConfigWire.editor.languageServers` and `.extensions`, carried
  whole; the settings window has an **Editor** screen listing the servers
  and the extensions, with an extension's switch (`ConfigScopeKey`
  `editor` and `extensions` reset it). `/devhub-config` reference
  entries: `editor.language_servers.*.*` and `extensions.*.*`.
- **Depends**: none.

#### X6 — Floats (Sonnet)

- **Scope**: `page/Float.tsx`, VS Code's hover look (`editor-extensions.md`
  "Floats"): Markdown through the conversation renderer, code through
  `monaco.editor.colorize`, anchored at a window position, with focus,
  scroll, `y`, and close on `<Esc>`/`q`/edit/move. The keys go through
  the page's routing, as the panel's do.
- **Files**: `page/Float.tsx`, `page/floatParts.ts` (pure keys), `page/editor.css`.
- **Tests**: the key model; Electron: placed at a cursor near each edge.
- **Depends**: none.
- **As built**: `editor-extensions.md` "Floats". Also touched, as the seam
  needed: `page/controller.ts` (`openFloat` `focusFloat` `closeFloat`,
  `Chrome.float`), `page/Chrome.tsx`, `page/main.tsx` (`passThrough`),
  `page/probe.ts`, `editor.html` (`font-src … data:` for KaTeX's fonts).

### Containers (after CW2)

| Id  | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Files                                                                                       | Tests                                                                                                                                  | Needs   |
| --- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| CW3 | Sonnet | `DevHub: Attach Container…` and Detach on a Workspace: `docker ps` on its machine, those that mount its folder (others disabled with the reason), ref by Compose labels else name, the row's facts (`container api`), `workspace.attachContainer` for XT16                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `main/shell/containers.ts`, the row menu, `model/commands.ts`                               | a fake docker: listing, the mount filter, attach and detach persisted                                                                  | CW2     |
| CW4 | Sonnet | `DevHub: Open Container Terminal` and the Editor's `:terminal`: a window in the Workspace's tmux session running `docker exec -it -u … -w … <id> <shell>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `main/shell/containers.ts`, `core/ex/commands/terminal.ts`                                  | the composed command for local and ssh; `:terminal` without a container is E                                                           | CW2     |
| CW5 | Sonnet | `:!` and filters in the toolchain, in the mapped folder with `%` mapped (E6's `main/editorHost/shell.ts` through `ToolchainRuntime`); the `:machine {cmd}` modifier (decision 1 of `container-workspaces.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `main/editorHost/shell.ts`, `core/ex/commands/shell.ts`, `core/ex/parse.ts` (the modifier)  | toolchain and machine runs over a fake docker; `%` mapped                                                                              | CW2     |
| CW6 | Opus   | Container files: `FileRef.on = "toolchain"` buffers read, written and polled through the toolchain runtime, `:e container:/…`, the marks (`[container]`, the breadcrumb, `:ls`'s `c`), hot exit keeping the `FileRef`; LSP answers outside every mount opening one **As built** (`container-workspaces.md`, "Path mapping", as built (CW6)): the bridge takes `FileRef` (`readEditorFile(file)`, `EditorFileWriteWire.file`, `watchEditorFiles(files)`, `EditorFileChangeWire.file`) and `getEditorContainer`; `EditorFiles<R>` over a runtime getter (asked at each act, held for the polls, which never start a stopped container) with the tree's operations on the machine's side alone, a second per page for container files (`containerFiles`: refused without a container, the toolchain asked at each look); `EditorWorkspace.container` (`containerRefName`); `BufferEntry.on`, `fileRefOf`, `machinePath`, `CONTAINER_PREFIX`, `bufferForPath`/`addBuffer`/`openPath` taking `on`, the session file version 2; `:e :sp :vs :tabe container:/…` (`NamedFile`), its own `:w`, `:w {machine file}` copying it, the rest refused by name; `jumpTo`, `CTRL-W ]` and `showDocument` opening one, and the page syncing it by its `FileRef` to the toolchain's host alone (`page/hosts.ts`); the marks (`TabLineItem.container`, `statusLine`'s `api:` name and `Container` flag, `:ls`'s sixth column `c`, `:ls c`); hot exit's `on` (backup header version 3). Also touched, as the seam needed: `core/ex/commands/{files,tabs,windows}.ts`, `core/execute.ts`, `core/actions/definition.ts`, `page/{controller,frames,Chrome.tsx,main.tsx,languageServers,extensionEditor,hosts}.ts`, `page/picker/pickers.ts`, `session/{buffers,open,persist}.ts`, `main/editorHost/{editorHost,hotExit}.ts`, `main/shell/appController.ts`, `main/runtime/container.ts`, the preloads and the Electron harness; `runtime/fakeDocker.fixture.ts` lifted out of `container.test.ts`. Tests: `editorHost/containerFiles.test.ts` (fake docker: read, write keeping the mode, E949, polling, a poll never starting a stopped container, a rebuilt id, the daemon down; no container refused), `page/hosts.test.ts`, `awaitResult.test.ts` (a definition into `/usr/lib` opening a marked buffer), `ex/commands/files.test.ts`, `session/{buffers,persist}.test.ts`, `page/{frames,hotExit}.test.ts`, `editorHost/hotExit.test.ts`, the CW6 case of `editor-under-electron.mjs`. Left: what only a live daemon or a Mac shows (the design's list); the page not told of an attach or detach; `gO` and an extension's view of a container file | `main/editorHost/files.ts`, `page/files.ts`, `session/model.ts`, `page/hotExit.ts`          | read, write, E949 and polling on a fake docker; a definition into `/usr/lib` opening a marked buffer                                   | CW2, X4 |
| CW7 | Opus   | Reopen in Container from `devcontainer.json`: labels, start if stopped, `devcontainer up` only on asking, the person's CLI resolved on the machine, the build log, `shutdownAction` for a container DevHub started (`startedId`), the worktree `.git` mounts (restore `runtime/worktreeMount.ts` from `e9f5c8d6^`, adapted)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `main/runtime/devcontainer.ts`, `main/runtime/worktreeMount.ts`, `main/runtime/buildLog.ts` | a fake `devcontainer` and docker: found, started, built after the question, the log written, shutdown rules, the worktree plan's table | CW3     |
| CW8 | Sonnet | `devhub toolchain -- <cmd>`: the Go CLI asks the app, which runs it through the Workspace's toolchain and streams stdout/stderr and the exit code back; refused outside a Workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `cli/*`, `main/cli/tell/*`                                                                  | the CLI's tests; the app side over a fake toolchain                                                                                    | CW2     |

### LSP (after LS1)

| Id   | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Files                                                                                                                                                                                                                                                                                                                       | Tests                                                                                                                               | Needs                                                           |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------- |
| LS1  | Opus   | The LSP client in the host (`editor-extensions.md` "What the client does"): servers per (name, root) from settings and part manifests, resolved in their place; initialize with the capabilities phase 2 uses (`utf-16`, `snippetSupport: false`); sync; `PathMap` both ways; cancellation; server → client requests; crash restarts; logs; `:lsp info/restart/stop/log` **As built** (`editor-extensions.md` "What the client does"): `src/extensionHost/lsp/*` (client, server, connection, convert, docText, writeGate); the host asks main `host/configuration` (servers with their `source`, the folder, the mounts; main's async `languageServers(workspace, roles, place)` gives the settings' to a toolchain host, and `partServersWire` joins XT3's manifest `servers` of approved `machine`/`toolchain` parts by role, `${extension}`/`${root}` resolved, a taken name or failed delivery said); every page message waits for it; `lsp/info/restart/stop/log`, `lsp/ask/showDocument/applyEdit`, `lsp/message/progress` new; `page/languageServers.ts` (messages, quick pick, `showDocument` for machine files, `applyEdit` refused until LS6) and progress in the status item; `ExContext.lsp` (`LspHost`) and `core/ex/commands/lsp.ts`; stdout back-pressure (`WriteGate`). The host imports `main/runtime/pathMap.ts` (the purity test allows it alone). Gaps: file operations in an edit refused (LS6 built them), a container file or URL from `showDocument` refused, the page not yet saying a settings change waits for the next host start, Lifecycle's "Start" rule not built (hosts from the page's start). Tests: `lsp/client.test.ts` (fake server: initialize, ordered sync, cancel, crash and restart then failed, container paths, idle stop, `:lsp stop`, a program not on PATH, back-pressure; pyright where present), `lsp/convert.test.ts`, `ex/commands/lsp.test.ts`, `page/hosts.test.ts`, `page/languageServers.test.ts`, `main/extensionHosts/servers.test.ts` | `src/extensionHost/lsp/*`, `core/ex/commands/lsp.ts`                                                                                                                                                                                                                                                                        | a fake server over stdio: initialize, sync in order, a request cancelled, a crash and restart, paths mapped through a container map | X1, X4, X5                                                      |
| LS2  | Sonnet | Diagnostics: markers in the theme's roles, `]d [d ]D [D` motions, `CTRL-W d` float, status counts, an extension's sources joined **As built** (`editor-extensions.md` "What the client does"): `motions/diagnostic.ts`, `actions/diagnostic.ts`, `page/diagnostics.ts` (`ExtensionDiagnostics`, `statusCounts`), `page/markers.ts` (`MarkerSync`), the theme roles `editorInfo.foreground` `editorHint.foreground`, `sortDiagnostics` in `core/languageFeatures.ts`; tests `core/diagnostic.test.ts`, `page/diagnostics.test.ts`, the X4 case of `editor-under-electron.mjs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `motions/diagnostic.ts`, `actions/diagnostic.ts`, `page/diagnostics.ts`                                                                                                                                                                                                                                                     | motions per cursor; counts; N-cursor case                                                                                           | LS1, XM                                                         |
| LS3  | Sonnet | `gd gD` deferred (S2's `motions/searchWord.ts`), `CTRL-]`, `CTRL-W ]`, `grt`, `gri` (several answers to a result list) **As built** (`editor-extensions.md` "What the client does"): `actions/definition.ts`, `gd`/`gD` deferred in `motions/searchWord.ts`, `core/locations.ts`, `ChangeContext.jumpTo`; tests `actions/definition.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `motions/searchWord.ts`, `actions/definition.ts`                                                                                                                                                                                                                                                                            | provider present and absent; a server error not falling back; another buffer; `dgd` searching text                                  | LS1, X2                                                         |
| LS4  | Sonnet | `K` hover in a float, `K` again focusing it **As built** (`editor-extensions.md` "Floats"): `actions/hover.ts`; the `Floats` port (`CommandContext.floats`, `LanguagePorts.floats`, `noFloats`, `FakeFloats`) over the controller's float; tests `actions/hover.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `actions/hover.ts`                                                                                                                                                                                                                                                                                                          | through the fake port; no provider                                                                                                  | LS1, X2, X6                                                     |
| LS5  | Sonnet | `grr` to a result list; `gO` to P1's picker, VS Code's symbol look                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **As built** (`editor-extensions.md` "What the client does"): `actions/references.ts`, `showLocationList` in `core/locations.ts`, the `SymbolPicker` port (`CommandContext.symbols`, `FakeSymbols`), the picker's `symbols` source (`page/picker/symbols.ts`); tests `actions/references.test.ts`, `picker/symbols.test.ts` | `actions/references.ts`, `page/picker/symbols.ts`                                                                                   | list contents; picker rows                                      | LS1, X2 |
| LS6  | Opus   | The edit applier (`editor-extensions.md` "The edit applier"): loaded and unloaded files, versions, file operations, one undo step per buffer, `workspace/applyEdit` **As built** (`editor-extensions.md` "The edit applier"): `WorkspaceEdit` is ordered steps, text edits or file operations (`FileOperation`, `isFileOperation`); the host converts LSP's and advertises `resourceOperations` and `textOnlyTransactional`; `page/workspaceEdit.ts` `EditApplier` (all or nothing for text only; in order, stopping at a failure, with file operations; hidden buffers left modified; versions against `PageHosts.version`; container files refused); the controller's `EditTarget` (`editBuffer`: one undo step, cursors carried; `load` waits for the read); `EditorPagePorts.createPath`/`renamePath`/`removePath`; `movedBuffers` lifted into `fileTree/model.ts`; `workspace/applyEdit` applied (`NO_EDIT_APPLIER` gone); the seam for LS7/LS8 `ChangeContext.edits.apply(edit, ctx)` with `FakeWorkspaceEdits` for the harness. Tests: `page/workspaceEdit.test.ts`, `core/languageFeatures.test.ts` (the seam: one undo step with the command), `convert.test.ts`, `languageServers.test.ts`, `client.test.ts` (the fake server's rename and `workspace/applyEdit` round trip; pyright's rename). Left: an Electron test of a server's edit; LS8 must turn the stale-buffer check off for `executeCommand`'s wait (a server's edit lands during it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `page/workspaceEdit.ts`                                                                                                                                                                                                                                                                                                     | each case; a moved version refusing all                                                                                             | LS1                                                             |
| LS7  | Sonnet | `grn`: prepareRename, the command input with the name, the applier                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **As built** (`editor-extensions.md` "What the client does"): `actions/rename.ts`; `awaitResult`'s `deadlineMs: "person"` and `ignoreChanges`; the `Prompts` port (`CommandContext.prompts`, `FakePrompts`) over `ports.ask`; tests `actions/rename.test.ts`, `awaitResult.test.ts`                                         | `actions/rename.ts`                                                                                                                 | through the fake port and applier                               | LS6, X2 |
| LS8  | Sonnet | `gra` in normal and visual mode: the quick pick, an edit or a server command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **As built** (`editor-extensions.md` "What the client does"): `actions/codeAction.ts`; the `executeCommand` request and `CodeAction.server`; tests `actions/codeAction.test.ts`, `hosts.test.ts`, `client.test.ts`                                                                                                          | `actions/codeAction.ts`                                                                                                             | through the fake port                                           | LS6, X2 |
| LS9  | Sonnet | `=` (O2's `operators/shift.ts`) and `gq` (O4's `operators/format.ts`) with range formatting; `:lsp format`; `gw` unchanged (check `:help gw`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | **As built** (`editor-extensions.md` "What the client does"): `core/formatting.ts`, `=`/`gq` over `rangeFormatting` with `tabSize`/`insertSpaces` in `at` (the host's 4-space fallback gone), `:lsp format`, `gw` unchanged (checked); tests `core/formatting.test.ts`, `client.test.ts`                                    | `operators/{shift,format}.ts`, `core/ex/commands/lsp.ts`                                                                            | with and without a provider; `.` of `=`; N targets in one batch | LS6, X2 |
| LS10 | Opus   | Completion: XM's verdict (Monaco's widget or E7's menu), `InsertContext.menu`, insert `<C-x><C-o> <C-n> <C-p> <C-y> <C-e>`, `'autocomplete'`, trigger characters, the accepted text in the insert log, N cursors **As built** (`editor-extensions.md` "Completion: Monaco's widget, spiked"): `insert/completion.ts`, `options/ls10.ts`, `page/completion.ts` (the provider and `windowMenu`), `suggestInternals` in `monaco/load.ts`; the port's `open(how)`, `accept(): AcceptedItem`, `LanguageFeatures.triggerCharacters`, `InsertContext.logAs`, `HookContext.features`/`menu`, `inputDone.typed`; `lsp/provides`' `triggers`; a click on a row is `<C-y>`; tests `insert/completion.test.ts`, the LS10 and click cases of `editor-under-electron.mjs`, pyright's completion in `client.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `insert/completion.ts`, `page/completion.ts`, `core/options/ls10.ts`                                                                                                                                                                                                                                                        | `.` after an accepted item; `<C-y>`/`<C-e>` with the menu shown and hidden; N cursors; Electron: the menu in insert mode            | LS1, XM                                                         |
| LS11 | Sonnet | Signature help: insert `<C-s>` and trigger characters, a float above the cursor **As built** (`editor-extensions.md` "Floats"): the `SignaturePopup` port (`InsertContext.signature`, `HookContext.signature`, `FakeSignature`), `page/signature.ts` `windowSignature`, `Floats.open`'s `follows`, `retriggerCharacters` joined into the triggers; tests `insert/signature.test.ts`, `convert.test.ts`, `client.test.ts` (fake server and pyright)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `insert/signature.ts`, `page/signature.ts`                                                                                                                                                                                                                                                                                  | through the fake port                                                                                                               | LS1, X6                                                         |
| LS12 | Sonnet | Semantic tokens: the full-document provider, `editorRoles`' semantic rules, off in large-file mode **As built** (`editor-extensions.md` "Floats"): `page/semanticTokens.ts` (`registerSemanticTokens`), DevHub's one legend (`SEMANTIC_TOKEN_TYPES`/`_MODIFIERS`) with the host re-encoding each server's tokens (`semanticTokensOf`), `SEMANTIC_SCOPES` in `monacoTheme.ts`, `semanticTokens` a request feature; tests `convert.test.ts`, `client.test.ts`, `monacoTheme.test.ts`, the LS12 Electron case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `page/semanticTokens.ts`, `model/themes/monacoTheme.ts`                                                                                                                                                                                                                                                                     | the legend mapped to roles; Electron: tokens drawn                                                                                  | LS1, XM                                                         |
| LS13 | Sonnet | `gc gcc` commenting (Neovim's), from `ctx.language` (O4's `gq` leader already takes it: X3). **As built**: `operators/comment.ts`, operator `gc` (`gcc`, `gcgc`, `{count}gcc`, visual `gc`, `.`, N cursors with a shared line toggled once). Neovim 0.10's toggle: all lines with text commented → uncomment (the string and one space after it, a closing string with the space before it), else comment at the smallest indent with `left ` (and ` right`); blank lines untouched and no reason to comment; a line left empty by uncommenting is emptied. Comment strings: the line comment, else the block comment around each line (`/* a */`, `<!-- a -->`), else `E: no comment string for '<ft>'` (fails). Cursor: first line of the target, linewise keeps its screen column, else the first non-blank. Gap: Neovim's `gc` text object (`dgc`; `gcgc` uncommenting the comment block, vim-commentary's `gcu`) is not built: a bare `gc` object would collide with the visual operator and the doubled key, so `gcgc` is `gcc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `operators/comment.ts`                                                                                                                                                                                                                                                                                                      | per language; no comment string; N cursors; `.`                                                                                     | X3                                                              |

### Extensions: what the Review extension needs, first

The Review extension is the first extension carved out and the API's
proving ground (`editor-extensions.md`, "The Review extension"), so the
XT tasks it needs come first, and its RV tasks follow them directly. The
XT tasks only other extensions need come after RV.

| Id   | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Tests                                                                                                                                                                                                                                                                                               | Needs             |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| XT1  | Opus   | The API and the manifest: `@devhub/api`'s `devhub.d.ts` (every signature of `editor-extensions.md` "The API", including `agents`, `links`, `storage`, `ui.active`, `host.*`, the `Page` members), the manifest schema with parts by role, each part's `node` flags and `capabilities`, page placement (`editor` for an Editor extension, `side`; no chord, decision 13), servers per part, `hosts` grants in settings, its validation, `apiVersion` 1. **As built** (`editor-extensions.md`, each "What an extension is"): `packages/extension-api/` (`@devhub/api`: `package.json` with `exports` `.` and `./std/*` → `std/<module>/index.ts` for XS1, `devhub.d.ts`, `test/sample/` an extension of three parts), not a pnpm workspace member (no lockfile change), formatted by the desktop's `fmt` (its path added), compiled by `test/extensionApi/devhubApi.test.ts` (the d.ts alone on ES2022 with no Node or DOM types; the sample resolved through `node_modules/@devhub/api` as `bundler` and `nodenext`; misuse refused; its members held equal to `API_MEMBERS`). The outline's synchronous `workspaces.list/get`, `storage.get` and `editor.documents` are async (messages); `settings.get` stays synchronous over a host-held copy. Added: `frames.serve`, the `Page` members (`placement`, `onDidClose`, `reveal(target)`, `frame(id)`), every component's node, `ActionItem`/`ViewSelection`, `Json`. `src/ipc/extensionManifest.ts`: `validateManifest`/`parseManifest`, `CAPABILITIES`, `HOST_SENSITIVE`, `UI_ONLY`, `API_MEMBERS` and `BROKER_MESSAGES` (the API as messages, each with its capability: XT3's broker checks these, X1's `extensionHost.ts` carries them as `ext/*` and `part/*`), `effectiveCapabilities` (a `ui` part's server is `host.exec`), `partsForEvent`, and the `hosts` grants (`parseHostGrants`, which X5's `validateExtensions` in `model/config.ts` now calls for the keys and names, `checkHostGrants` for main against the installed manifest, `partPlace`, `grantedAt` with the `hostsLine`). The manifest gains `command.part` and a part's `host` declarations (what `host.fs`/`exec`/`net` reach); (the `side` chord of the first build is gone, decision 13). Left: `settings` values against the manifest are X5's/XT2's to check; one `links` holder per DevHub is XT2's install check | `packages/extension-api/*`, `src/ipc/extensionManifest.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | manifests valid and each refusal; the d.ts compiles in a sample extension                                                                                                                                                                                                                           | —                 |
| XT2  | Sonnet | Install: `gh release download`, sha256 lock (with the capabilities approved), unpack, delivery of each part to its place, the update check in the settings window, `bundled-binaries.md` and `bundledBinaries.test.ts` naming the exception. **Extensions are never bundled** (`editor-extensions.md`, decision 18): the first plan's bundled loading (`extensions/bundled.json`, `build:extensions`, `bundled.ts`) is removed. **As built** (`editor-extensions.md`, "Packaging, versions, updates"): `main/extensions/{install,tgz,lock,checks,deliver,updates,service}.ts`, `ipc/extensions.ts`, the settings window's Extensions group, `bundledBinaries.test.ts` naming the one place that fetches a release. Left to others: the approval question writes `approved` (XT3, `ExtensionLock.recordApproval`); `devhub --tell extensions forget` calls `ExtensionLock.forget` (CLI); starting parts from what is installed (XT3/X1); XT6's chord-is-free check at install. **Since** (decision 19): only an immutable release is installed (`gh api …/releases/tags/<tag>`'s `immutable`), and the asset is checked against its attestation (`gh release verify-asset … --format json`, the statement read) before the lock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `main/extensions/{install,lock}.ts`, the settings window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | a fake `gh`: install, a moved tag refused, delivery to a fake host                                                                                                                                                                                                                                  | XT1, X5, XN       |
| XT3  | Opus   | Parts and **the broker**: one process per `machine`/`toolchain` part instance with its `node` flags, activation events, every `part/*` and `ext/*` through the broker in the UI host (no machine ↔ toolchain port), the caller known by its port, capability checks against the manifest, the lock and the per-host grants (`local` vs remote, containers remote), the approval question per version, `PermissionError` naming the grant, the call log per extension (`:ext log`, summarized arguments, redaction), `:ext info`, `deactivate` and kill, the hosts providing `@devhub/api` and `std` at run time; `process-model.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `src/extensionHost/parts/*`, `src/extensionHost/broker/*`, `main/extensions/approval.ts`, `docs/process-model.md` **As built** (`editor-extensions.md`, "The broker's messages"): `src/ipc/extensionBroker.ts` (the messages; `UiHostConnect.place`, `HostPeer` `uiPart`, `RPC_ERRORS.permission`/`refused`, protocol 2), `src/extensionHost/parts/{processes,runner,context,api,flags}.ts` (a part is the host program with `--part`, forked under `--permission` in the login environment; `@devhub/api` and `std/{exec,log,pages,watch}` by `module.registerHooks`), `src/extensionHost/broker/{broker,callLog}.ts` (`serve`/`publish` for later rows; unbuilt members refused naming their row), `main/extensions/{approval,running}.ts` (the question, the lock, the configuration, delivery, install at start), `ExtensionHostsPorts.extensions`; the real-hosts harness shared (`main/extensionHosts/realHosts.fixture.ts`); tests `main/extensions/parts.real.test.ts` (three parts on this machine, the fake ssh and a toolchain over it), `extensionHost/broker/broker.test.ts` (a forged caller, the approval once), Electron's part check in `test/extensionHost/`. Left: `:ext info`/`:ext log` as ex commands are the page's (X4, XT5/XT6) over `ext/info`/`ext/log`; `part/runUi` is XT4's | a sample extension of three parts calling each other locally and over the fake ssh, every call seen by the broker; a host-sensitive call from a remote part refused and then granted per host; a forged caller on a host limited to that host's grants; a crash; the log has no secret or text body | X1, XT1, XT2, XS1 |
| XT4  | Opus   | The UI part runner: a hidden renderer with `sandbox: true`, no Node, the port bridge only, CSP `connect-src 'none'` with `'wasm-unsafe-eval'`; one Worker per `ui` part with its port to the broker; a Worker terminated alone, the runner restarted under the restart rule; `std` provided to Workers **As built** (`editor-extensions.md`, "The `ui` part runner"): `main/extensions/uiRunner.ts` (`UiRunner`, `uiPartStart`, `electronRunnerPage`: an unattached `WebContentsView` in a session of its own serving `out/ui-runner/` with `UI_RUNNER_CSP` as a header, no permission, no network), `src/extensionUiRunner/{protocol,preload,runner,worker,moduleSource}.ts`, `scripts/build-ui-runner.mjs` (`build:ui-runner`, in `build`; `tsconfig.uiRunner.json` in `typecheck`); `HostsExtensions.runUi(repository, port)` and `uiHostGone(reason)`; the page relays each part's port to its Worker and says `part/exited` before closing it (throw, unhandled rejection, 10 s without a pong); the broker takes a `uiPart` port closing while it runs as a crash under the rule; the format rule moved to `extensionHost/parts/format.ts` and the provided-module shim to `provided.ts`, shared. A `ui` part's bundle is imported from `blob:` with its `@devhub/api` specifiers rewritten (ESM) or wrapped (CommonJS); `std/watch` refused. Left: WASM only from bytes in the bundle (no member reads `dist/*.wasm`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `main/extensions/uiRunner.ts`, `src/extensionUiRunner/*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Electron: a `ui` part answering a call; `fetch` and `require` failing in it; a hung Worker terminated; a `.wasm` module loaded                                                                                                                                                                      | XT3               |
| XT5  | Sonnet | Commands: one `defineEx` per extension from its manifest (`Registry.with`), subcommand completion, the command with no subcommand, palette entries; `:ext info`, `:ext log` **As built** (`editor-extensions.md`, "An Editor extension's commands"): `EditorStartWire.commands`, `ext/commands`/`ext/run`/`ext/complete`, `Broker.ask`, `ExSpec.complete: "extension"`, `editor/page/extensionPage/editorPages.ts`. Left: palette entries (done by decision 15: `editor-extensions.md`, "An Editor extension's commands"; `:ext` and a non-Editor extension's `:Name` are removed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `page/extensionPage/editorPages.ts`, `core/cmdlineComplete.ts`, `broker/broker.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `:Name sub args`; `:Name` alone; completion; a part not activated yet being activated                                                                                                                                                                                                               | XT3               |
| XT6  | Opus   | The page renderer and its placements: the pure key model, the tree diff, a `list` drawn; `editor` placement (`kind: "page"` in the session and its persistence, `:ext open`, routing before the engine, FT1's way) and `side` placement (a right-area tab of `model/sideArea.ts` from the manifest, its title, badge and `Cmd+Q` chord checked free, the keys of a page with no Editor around it); `onDidShow`/`onDidHide`, `reveal` **As built** (`editor-extensions.md`, "Drawing a page, and its surfaces"): the surfaces' messages `page/open`, `page/event`, `page/render`, `page/badge`, `page/reveal`, `ext/workspace`, the `side` peer and its port (`startPageHostPages`, `ExtensionHosts.attachSide`), `ext/info`'s `page`; `extensionHost/broker/pages.ts` (`publish`'s filter gets the subscription `id`); `editor/page/extensionPage/{model,surface,Page,PageWindows,editorPages}`, `page.css`; `BufferEntry.page` and `openPage`, `:ext open`; `PageHosts`' `ui`; `SideTab` `page:<repo>`, `PageHostWire.pages`, `shell/pageHost/PageHostPages.tsx`; `pageChords`/`pageChordProblem`, `ChordLayout.pages`, the router's `page` decision, `InstallEnvironment.chords`. Tests: `model.test.ts`, `persist.test.ts`, `broker.test.ts` (pages through a fake `ui` part), `keyRouter.test.ts`, `pageHostPages.test.tsx`, Electron (`test/editor`): `:ext open` in a split at the left, its keys, `CTRL-W` out and back, `:q`. Left: Electron with a real `ui` part and the badge (XT4), the side tab by its chord in the app (a page-host-page extension in `test/app`'s fixture); `:ext info`/`log` (XT5); a `down` part's message on its page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `session/*`, `page/extensionPage/{model,Page}.ts*`, `page/main.tsx`, `model/sideArea.ts`, `shell/pageHost/*`, `main/shell/chords.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | keys on the model; persistence; Electron: a page in a split, `CTRL-W` out and back; a side tab by its chord, its badge                                                                                                                                                                              | XT3               |
| XT7  | Sonnet | `list` with sections and sticky headings, `toolbar`, `empty`, row `actions` and `menu` (the quick pick), `g?` **As built** (`editor-extensions.md`, "Lists: sections and rows"): sections as heading rows in `model.ts`, the `ask` effect and `ExtensionPage#ask` (Editor's `askEditor`; the right area's new `askPage`/`askPageHostPage`), `m`/`<S-F10>`, toolbar/`empty` strips (`stripKey`, page-wide button keys), `g?`; `PAGE_FILTER_INPUT` now exported from `List.tsx`. Tests: `model.test.ts`, `pageHostPages.test.tsx`. Left: icons                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `page/extensionPage/{List,Toolbar}.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | keys and rendering                                                                                                                                                                                                                                                                                  | XT6               |
| XT8  | Sonnet | `form` fields (insert-like entry and `<Esc>`), `table`, `markdown`, `text`, `badge`, `progress`, `kbd`, `split` **As built** (`editor-extensions.md`, "Splits, forms and tables"): `leaves`/`childKey` (a split's panes keyed under it), `formModel.ts`/`Form.tsx` (change reported on leaving a field, `PAGE_INPUT`), `tableModel.ts`/`Table.tsx` (the person's local sort), `Display.tsx`, `keyLabel.ts`; `PAGE_FILTER_INPUT` is `PAGE_INPUT`. Tests: `model.test.ts`, `keyLabel.test.ts`, `pageHostPages.test.tsx`. Left: icons, a table's filter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `page/extensionPage/{Form,Table,Display,…}.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | field entry and leave; table sort                                                                                                                                                                                                                                                                   | XT6               |
| XT9  | Opus   | `codeView` and `diffView` (`editor-extensions.md` "Code in a page"): declared as data, rendered by DevHub with the Editor's Monaco bundle (`monaco/load.ts`), theme and fonts in both placements (the side area's renderer loads the Editor's bundle; no iframe, no extension Monaco); `codeView` one read-only model; `diffView` inline as a synthesized model of merged lines with both numbers, the diff grounds as decorations, a mark column, threads and a composer as view zones in the UI font; `diffView` side by side over Monaco's diff editor; mouse selection copying without numbers **As built** (`editor-extensions.md`, "Placements: the right area and the Editor"): `CodeView.tsx`, `DiffView.tsx`, `viewParts.tsx` (lazy in `Page.tsx`), `diffModel.ts` (Myers, `MergedLine` with both numbers, `viewLineOf`, `bothNumbers`, `codeText`); `monaco/theme.ts` (`THEME_NAME`, `wearEditorTheme`, moved), `languageForPath` moved to `monaco/languageConfig.ts`; the diff roles in `editorRoles.ts`/`monacoTheme.ts`; `PageEffect` `copy`/`compose`, `ExtensionPage.attachView`, `PageSurface.writeClipboard`; `PageHostBridge.onEditorTheme`/`writeClipboard`, `EditorHostPorts.pageHostPages`; `PageHostPage` keys in the capture phase. `createDiffEditor` needs nothing more in `load.ts`. Tests: `diffModel.test.ts`, `model.test.ts`, Electron in an Editor page (`test/editor`) and, through XT4's runner and the real UI host, in `side.html` (`test/extensionHost`). Left: `{ file }` sources (said in the region), thread `fromLine` ranges, read-only Vim and view actions (XV1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `page/extensionPage/{CodeView,DiffView}.tsx`, `page/extensionPage/diffModel.ts`, `monaco/load.ts`, `shell/pageHost/*` (loading the bundle)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | the merged model's lines and numbers; Electron: both views drawn in the theme in an Editor page and a side tab, a thread and a composer placed, copy without numbers                                                                                                                                | XT6               |
| XV1  | Opus   | The engine's read-only view mode: `BufferEntry.kind: "view"`, the registry subset it keeps (motions and counts, `/ ? n N * #`, `gg G`, scrolling, visual and `y`, marks and the jump list), changing commands unbound and their keys E21 unless a page action takes them, page actions layered by `Registry.with` with the free-key check and declared overrides (`g?` lists them), the cursor and visual range handed to an action in the view's lines (a `diffView`'s with both numbers and side), `CTRL-W h/l` between side-by-side models **As built** (`editor-extensions.md`, "A view's keys: the view mode"): `core/view/mode.ts` (`viewRegistry`, `checkViewActions`, `viewPort`; every built-in classified kept, changing or dropped), `CreateEngine.readOnly` (no `BufferEntry` kind: a view is no session buffer), `core/testing/viewVim.ts`, `viewKeys.ts` (`ViewKeys`, one engine per side, both numbers and the side, the composer by `i a I A`, mouse, the `/` line and messages under the view), `PageEffect` `view` replacing `compose`, `PageView.key`, `ExtensionPage.viewHelp`/`writeClipboard`, `helpQuestion` with a view's keys, the carets in `monaco/view.css`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `core/view/*`, `page/extensionPage/viewKeys.ts`, `core/testing/*` (a view harness)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | each kept command in a view; a changing key's E21; an action on a free key and an override; a visual range handed over; N cursors absent (one cursor in a view)                                                                                                                                     | XT9               |
| XT10 | Sonnet | UI services and UI state: `notify`, `ask`, `input`, `pick`, `clipboard.write`/`read`, `browser.open` (http and https), `terminal.run` (machine or toolchain), `ui.active`/`onDidChangeActive` (mapped into the part's place), `ui.theme`, `workspaces.list/get` **As built** (`editor-extensions.md`, "UI services and UI state"): `ext/service`, `ui/active`, `broker/themeChanged`; `extensionHost/broker/services.ts`, `main/extensions/services.ts`, `model/themes/extensionRoles.ts`, `containerRunWindow`. Left: `workspaces.onDidOpen` fires when an Editor page of a Workspace first connects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `page/extensionUi.ts`, `main/extensions/services.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | each through a fake part, a `toolchain` part's paths mapped; capabilities refused                                                                                                                                                                                                                   | XT3               |
| XT11 | Sonnet | Secrets, settings and storage for parts: slots mapped in settings, the value main → the broker → the part's host, `secrets.set`, per-host `secrets` grants; `ctx.storage` and `workspace.storage` (per folder and machine) kept by main; `devhub --tell extensions list\|forget\|update` **As built** (`editor-extensions.md`, "Secrets, settings and storage for parts"): `BrokerExtension.secrets`, the broker's `secrets.*`/`storage.*` services, `main/extensions/{secrets,storage}.ts`, the `extensions-*` tell verbs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `main/extensions/{secrets,storage}.ts`, `cli/*`, `main/cli/tell/*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | a value never on a page wire or in a log; an unmapped slot's message; storage round trip per Workspace                                                                                                                                                                                              | XT3               |
| XT12 | Sonnet | Agents, links and the Editor's open: `agents.beside`, `agents.send` (`queueInjection`, confirmed, refused with no Agent beside), `links.handleFile` (one holder, before the Editor), `editor.open(…, { at, reveal })` showing the エディタ tab beside the same Agent **As built** (`editor-extensions.md`, "Agents, links and the Editor's open"): `MainServiceParams.reach`, `link/file`, `BrokerServices.offerFile`, `ExtensionHosts.offerFile`, `openForExtension`/`agentBesideIn` in `appController.ts`; the services are in `main/extensions/services.ts` (there is no `agents.ts`). Left: `split`, and `links.handleFile`'s second holder is refused at registration, not at install                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `main/extensions/agents.ts`, `main/shell/externalLinks.ts`, `page/extensionEditor.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | a send queued and refused; a link taken and passed on; open with reveal                                                                                                                                                                                                                             | XT3               |

### Standard library

| Id  | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Files                                                                           | Tests                                                                                                                                | Needs    |
| --- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| XS1 | Opus   | `@devhub/api`'s `std` layout, versioned with the API; `std/exec` (the Runtime's semantics in the part's place: login environment, `resolveProgram`'s search and "unavailable", argv only, line streams, cancellation, non-zero exit as an error; over `host.exec` in a `ui` part), `std/watch` (`fs.watch` else the cadence poll, settled, `HEAD` and refs), `std/log` **As built** (`editor-extensions.md`, "The standard library"): `std/<module>/index.ts` with no Node or DOM types (Node through an unresolved `import()`), every function taking `ctx` first. `std/exec`: `exec`, `lines` (an `AsyncIterable` with `ended`, which alone carries failure, and `cancel()`), `resolveProgram`; `ProgramUnavailable` (`runtimeUnavailableMessage`'s sentence, a copy held equal by a test: main's `rootDir: src` cannot import `packages/` until CW2 opens it), `ExecError`, `ExecCancelled`; the part's own environment is the login one (XT3 must start parts in it); the search is `spawn`'s, since the permission model refuses reading `PATH` directories, with `command -v` telling a missing program from a missing `cwd` or interpreter; process group, no stdin unless given, SIGKILL on cancel; in a `ui` part over `host.exec`, with `cwd`/`env`/`stdin`/`signal`, `lines` and `resolveProgram` refused. `std/watch`: `watchFolder`, `watchGit` (`HEAD`, packed and loose refs, a linked worktree's common directory; not the index) → `Watch { mode, reason, close }`; settled 500 ms and serialized; poll every 2 s (`ctx` has no cadence) when the watch cannot arm, fails, or gives nothing (a minute's snapshot check); an ungranted path refused by name. `std/log`: `logger(ctx, { level, scope })`, `debug`/`info` → `log.info`, `warn`/`error` → `log.error`. Left: XT3 provides the modules at run time and starts parts in the login environment; RV1's `fs.read` must grant a linked worktree's `.git` | `packages/extension-api/std/{exec,watch,log}/*`                                 | on Node locally and over the fake ssh: a missing program's sentence, cancellation, a settled burst, a poll where watch gives nothing | XT1      |
| XS2 | Sonnet | `std/pages`: `list` and `tree` models (sections, grouping, single-child folders as one row, selection kept across renders), `table` (columns, sort), `form` (fields, validation, dirty state), producing XT1's component trees. **As built** (`editor-extensions.md`, "As built (XS2)" in "The standard library"): `listModel`, `treeModel`, `tableModel`, `formModel`, each a stateful object with `set`/`apply`/`render`; focus and collapse kept by row id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `packages/extension-api/std/pages/*`                                            | pure tests: folding, selection kept, sort, validation                                                                                | XT1      |
| XS3 | Sonnet | `std/docker`: `ps`, `inspect`, `logs -f`, start/stop/rm, `compose` by project and service, over `std/exec`, parsing `--format json` in the pure module CW2's `main/runtime/container.ts` also imports **As built** (`editor-extensions.md`, "The standard library", `std/docker`): `std/docker/{index,parse}.ts`; `parse.ts` is pure and main reads it through the symlink `main/runtime/dockerJson.ts` (`rootDir: src`); `container.ts`, `pathMap.ts`, `devcontainer.ts`, `shell/containers.ts` import `PS_FORMAT` (now `{{json .}}`, one object per line), `parsePs`, `parseInspectedContainer`, `mountsFromInspect`, `dockerRefusal`; the hosts provide `@devhub/api/std/docker`. **Left**: nothing run against a real Docker daemon                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `packages/extension-api/std/docker/*`, `main/runtime/container.ts` (the import) | against a `docker` that is a script: each call and parse; a missing daemon's sentence                                                | XS1, CW2 |
| XS4 | Sonnet | `std/lsp`: typed requests and notifications to a part's declared servers, `workspace/executeCommand`, a status tracker, position conversions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `packages/extension-api/std/lsp/*`                                              | against a fake server                                                                                                                | XS1, LS1 |

### Review (after the XT tasks above)

In `statiolake/review-relay` (`editor-extensions.md`, decision 11): RR1
in its core, RV1–RV3 in its `devhub/`, from the DevHub tag that has the
API they need; RV4 in this repository, pinning the release and removing
the in-tree tab. Files of RR1–RV3 are that repository's paths.

| Id  | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Files                                                                                                                                     | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Needs                                              |
| --- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| RR1 | Opus   | The core, in `statiolake/review-relay`: vscode-review-relay's comments-only core merged back in (its `attach` boundary, `session`, `host`); the stdio boundary carrying what `devhub/` needs: a scope as diff arguments (`--branch`, `HEAD`, `X`, `--merge-base X`; the right side the work tree, `X..Y` refused), the changed files with statuses, renames' old paths and untracked files, a file's view (every line, both numbers; an unchanged file as it is), marks per diff (set, clear, clear all, a mark kept for a file that leaves the diff, viewed again when the content comes back), the changed-since view and the lines changed since (`•`), and an import of a mark with its snapshot blob (for RV4); the core prebuilt for darwin and linux, amd64 and arm64; the release workflow building `devhub-extension.tgz` beside the VSIX from the one tag                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | the core (`internal/*`, `cmd/`), `.github/workflows/*`                                                                                    | `reviewHost.test.ts`'s and `model/review.test.ts`'s cases ported to Go (cases, not code) on a real git repository; the boundary's requests; a reproducible build of `bin/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | XT1                                                |
| RV1 | Opus   | The `machine` part: the core of the machine's platform run from the extension's directory over its boundary, the scope's files, views and marks from it, following the folder and `HEAD` with `std/watch` while the page is shown, asking the core again; state in `workspace.storage` **As built** (statiolake/review-relay `devhub-core`, `devhub/`; here: `${git}`): `devhub/` is a pnpm package (`@devhub/api` as `github:statiolake/devhub#4212772…&path:/packages/extension-api`, a commit since no DevHub tag carries the API yet; npm cannot take a git dependency with a path, so `scripts/devhub-extension.sh` and the workflows use pnpm; statiolake/devhub being private, review-relay's CI and release need a `DEVHUB_API_TOKEN` secret, not set yet); esbuild bundles `src/machine/index.ts` to CommonJS `dist/machine.js`, `@devhub/api*` external. Manifest: `name` `review`, `version` the tag's (`0.5.0` now, checked by the release), `activation` `[]` (the ui part's calls start the machine part; RV2 adds `page` and the `ui` part), the machine part with no capabilities, `node.exec` the four `${extension}/bin/{darwin,linux}-{amd64,arm64}/review-relay` (the asset's layout, not the design's single path), `fs.read: ["${root}", "${git}"]`. `core.ts`: `review-relay attach --workspace <folder>` as a Node child (`std/exec` cannot carry it: its stdin is written once and closed), started on the first request, requests sent after `attached`, answers by id, a non-2xx rejects with the core's sentence (`CoreError`); its end (an `error` line, an exit) rejects what waits, is logged with stderr's tail, and the next request starts it again; `deactivate` closes its stdin. `protocol.ts` is RV2's contract: handlers `session`, `files(scope)`, `view(scope, path, full?)`, `mark(scope, [{path, hash}])` (`hash: ""` clears), `clearMarks(scope)`, `importMarks(scope, {path: blob})` (RV4), `follow(scope)`/`unfollow()`, `state.get`/`state.set`; `Scope` is `{kind: branch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | uncommitted                                                                                                                               | revision, revision}` (`X...`sent as`--merge-base X`; every other rule is the core's, its sentence passed on); the answers are the core's shapes as they are. Following: `follow`arms`watchFolder(folder)`and`watchGit(the core's root)`once (each mode logged), reads the scope now and after each settled change, core`state`event or mark, one read at a time, and calls the ui part's`review.changed`with`{workspace, scope, files}`or`{workspace, scope, error}`only when it differs from what was last told (the broker does not say which Workspace a call to the ui part comes from, so it is in the payload); a failed call is logged.`navigate`events are not drawn (DevHub's comments are not the core's threads). State:`workspace.storage`key`review`, `ReviewState`v1 (scope, recent ≤ 10, list tree/paths, sinceViewed, onlyUnviewed, mode, nextId, comments as`review.json`'s), checked whole on read and write, an invalid value an error naming the field. **Here**: the manifest's `${git}` (`editor-extensions.md`, XT1's As built); `flags.ts` `gitReadPaths`and`outermost`(Node 22.23 denies a directory granted after a path inside it, which a linked worktree's`.git/worktrees/<name>`granted before`.git`hit);`parts.real.test.ts`'s folder is now a linked worktree and its machine part runs `watchGit`under the seat belt. Tests: in`devhub/`, vitest through a context doing what DevHub's does for the members used, with the real core and the real `std/watch` on real repositories (scopes, renames, untracked, a range refused, views, marks changed since and viewed again, import, following a write, a commit, a linked worktree's HEAD and common refs, a refusal told, the core killed and started again, state), and the purity test (`@devhub/api`, its `std`, `node:\*`, its own files); run once, not committed, through DevHub's real hosts and broker as `parts.real.test.ts`does, with the packaged extension, on this machine and over the fake ssh: the core attached under the seat belt, following in`events`mode in a linked worktree,`review.changed`on a write and on`main`moved in the common directory, a mark, a view,`workspace.storage`. **For RV2**: handle `review.changed`; call `follow`in`onDidShow`and`unfollow`in`onDidHide`; keep the state through `state.get`/`state.set`(the ui part has no`workspaces`); add the ui part, `page` and its activation to the manifest, with no chord (decision 13). Left: the CI secret; a DevHub tag to replace the commit pin. | `devhub/{manifest.json,src/machine/*}`             | through `@devhub/api`'s test host at the pinned DevHub tag, on a real git repository, locally and over the fake ssh; the purity test (`@devhub/api` only) | RR1, XT2, XT3, XT11, XS1 |
| RV2 | Opus   | The `ui` part: the page in the `side` placement (title, chord `Cmd+r`, the badge of files still to view), toolbar (scope, revision with recent ones, counts, the base the core chose), the file list as tree or paths (`std/pages`), the file through `diffView` inline (the base or snapshot against the work tree, `•` marks, `s`; `codeView` for an unchanged file), comments pending and single on the line or a visual range, questions, submit, sending with `agents.send`; the keys of `review.md` "Keys" in the list, and in the file the map of `editor-extensions.md`'s decision 12 over read-only Vim **As built** (statiolake/review-relay `devhub-core`, `devhub/src/ui/`; here: `part(role, { workspace })`, action keys, a view's folds): `devhub/` builds `dist/ui.js` as one CommonJS file (`platform: neutral`, `@devhub/api*` external) and pins `@devhub/api` at `41990d0c`. Manifest: `activation: ["page"]`, `page: { title: "レビュー", icon: "diff", placement: "side" }` (no chord: `show_page:statiolake/review-relay`, decision 13), the `ui` part with exactly the design's capabilities, and settings `review_comment`, `review_submitted`, `review_question` whose defaults are DevHub's texts **with `マスターより: ` in them** (`agents.send` sends the text as given; DevHub's `master_prefix` is not applied). `index.ts`: `review.changed` handled at activation, dispatched by its `workspace`; one `ReviewPage` per `pages.onOpen` (`review.ts`), its machine part reached by `part("machine", { workspace })`; a close ends the page's following only if it is still that Workspace's page. `ReviewPage`: nothing at open (no core is started for a page never shown, so the badge, the number still to view, comes at the first show); `onDidShow` reads the state once (`state.get`), asks `agents.beside` and calls `follow(scope)`; `onDidHide` `unfollow`; a `review.changed` for another scope than the one shown is dropped; a scope or revision change saves the state and follows again (or reads at once when hidden). The person's actions run one at a time (`queue`), each on the state the last left; `show`/`changed` are outside that queue (`follow` waits on `review.changed`). `render.ts`: regions top to bottom — toolbar `bar` (scope select, the core's base, `確認済み n/m`, `t` `u` `s` `X` buttons, the sending mode select, `S`, `r`), the revision form (text field, recent select, 履歴から消す) under 指定, error and notice texts, the submit markdown and form (overall comment, レビューを送信, やめる) while submitting, the file's toolbar (path, rename, 変更なし, changed since, 確認済み, 確認して次へ, the core's notice), and a vertical split of the list (`std/pages` `treeModel`, tree or paths; row actions `<Space>` viewed — a folder's files: marked when any is to view, else cleared — and `x`) and the file: an inline `diffView` whose old side is the core's ` `/`-` lines and new side ` `/`+` (DevHub diffs them again: marks, threads and the composer are placed by side and number, never by view line), `sinceLines` as `•` marks, comments as threads (`comment-<id>`, 編集 for a pending one, 削除), the composer; a `codeView` for a file with no change; `empty` for none, loading, binary. View actions: decision 12's map without `e` (RV3's). A view action's position goes back to the core's line by its new number, else its old (`lineIndex`), and the range is `rangeOf`/`rangeLabel`/`commentText` ported from `model/review.ts`. `X` asks with `ui.ask`. **Here**: `part(role, { workspace })` (`devhub.d.ts`, `PartCallParams.workspace`, `context.ts`, both runners, the broker: a `ui` part names a Workspace with one of the extension's pages open, else refused; a host part only its own) — a `ui` part's `part(role)` went to the Workspace whose page last activated it, so with two Workspaces' areas open one page reached the other's core; `extensionPage/model.ts` `actionKeys` reads an action's key with `parseKeys` (`<Space>` is the space typed: a row's `<Space>` was never taken; a key that does not parse is refused and said), and a toolbar's button and a form's checkbox take the space typed (they compared `"<Space>"`); `monaco/viewFolding.ts`: an editor with folding off (a page's view) has no folds (at `41990d0c` itself `j`/`G` in a view threw "folding is off"; renderer-side, so no re-pin, but RV4's DevHub commit must have it). Tests: `devhub/test/ui.test.ts` (`reviewTab.test.tsx`'s cases ported to actions: a range comment pending, single sent, `?`, no Agent refused and nothing recorded, `Space`/`x`, changed since opened with only those changes and `s`, `t` `u` `X`; and following, submit, edit/delete, the old side, next change/file, the revision and recent ones, a refusal told, the actions queued, `codeView`), the purity test (the ui part: no `node:*`, no `std/watch`, of the machine part only `protocol.ts`); here `broker.test.ts` (two Workspaces' pages each reaching its own machine part, a third refused), `model.test.ts`, `viewKeys.test.ts`. Run once, not committed: the rendered trees through `renderPage`/`refusedActions`/`checkViewActions` (nothing refused; the list's and toolbar's keys land), and in DevHub's Electron the packaged extension with the real runner, UI host, machine host and core in `side.html`: the inline diff drawn, `<Tab>`×3 `j` `c`, text, `<C-CR>`: the comment sent to a fake Agent in the settings' words, its thread drawn, `workspace.storage` saved; `<S-Tab>` `<Space>`: the core's mark, `確認済み 1/1`. **Left**: a Workspace's hosts start only with its Editor page (`hosts.ts` `attachPage`; the page exists once the エディタ tab was shown, `syncEditorViews`), so until then the page says "no machine host of w1 is running…" (the Electron check stood in an Editor page): RV4 (and DK1, PH1: any side page with a machine part) needs it fixed before the in-tree tab goes; `Cmd+Shift+Enter` (the other way) cannot be said: a composer has one submit (the toolbar's mode chooses); `e` and `<CR>`/`o` into the Editor are RV3's; the toggle by a chord in Electron (decision 13 removed the chord; the harness has no main-process chord path); the ui part over the fake ssh (the machine part's ssh path is RV1's). | `devhub/src/ui/*`                                                                                                                         | `reviewTab.test.tsx`'s cases ported; Electron (DevHub's, at the pinned tag): the tab by `Cmd+Q Cmd+R`, a comment sent to a fake Agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | RV1, XT4, XT6, XT7, XT8, XT9, XV1, XT10, XT12, XS2 |
| RV3 | Sonnet | Two-way navigation: `e`, and `<CR>`/`o` on a hunk or file row, open the Editor at the line beside the same Agent; `:Review` and `Cmd+Q Cmd+R` in the Editor open the review of the current file at the cursor's line; positions kept both ways; file links beside the Workspace's Agents into the review (`links.handleFile`); then a release of `statiolake/review-relay` **As built** (statiolake/review-relay `devhub-core`, `devhub/src/ui/{navigate,index,review,render}.ts`, `manifest.json`; no DevHub change): `e` is a view action (`overrides: ["e"]`) and a file row's action: in the file the cursor's new-side number (a deleted line: the next line that exists), on a row the first change, then `workspace.editor.open(file, { at, reveal: true })`. **Editor → review**: the manifest gains `command.ex` `Review`, and the `ui` part registers `:Review file` (replaced by decision 15: the palette's "Review: Open Current File", `command.palette`) (the Editor's current file at its cursor, always). A bare `:Review` and the person's `show_page` binding only _show_ the page (XT5: `:Name` alone opens its page, no hook runs), so the page, on `onDidShow`, takes `ui.active()`'s file and line when they differ from the place last taken or given (`#editorSeen`, set too when `e` opens the Editor): a heuristic, since a page cannot tell which surface the person came from; the same place leaves the review where it is (positions kept both ways), a file outside the folder or an unsaved buffer (`editor.documents()`' `modified`) is said. A file link (`links.handleFile`) opens the file in the review at its line and shows the page, for a Workspace with a page open; the ui part registers it when it activates, so a link before the first page opens falls to the Editor. Manifest capabilities added: `workspaces` (the ui part's only way to a Workspace's `editor`, XT12) and `editor.read` (`documents`). **Left**: `<CR>`/`o` on a file row stay `activate` (the file into the review, review.md "Enter into the file"; a tree row's keys are the model's), not the Editor: `e` is the row's key; a bare `:Review` running the cursor path needs DevHub to run a default registration (a broker/`extensionCommandEntries` change, the master's call); the Electron round trip (the known gap: hosts start only with the Editor page) and the release tag (CI secret) are not done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `devhub/src/ui/navigate.ts`, `devhub/manifest.json`                                                                                       | each direction through fakes; positions kept; Electron: Editor → review → Editor at the same lines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | RV2, XT5, XT12                                     |
| RV4 | Opus   | The switch, in DevHub: remove the in-tree tab (`shell/pageHost/ReviewTab.tsx`, `main/review/*`, what is left of `model/review.ts`, the side IPC and preload pieces, `SideTab`'s `"review"`); convert `<userData>/review.json` into the extension's Workspace storage once and delete it, its marks and the snapshots under `refs/devhub-review/<id>` handed to the core's import (then `git update-ref -d`); move `review_comment`, `review_submitted`, `review_question` from `[orchestrator.texts]` to the extension's settings with a diagnostic for the old keys; rewrite `review.md` for the extension, saying the person's settings name `statiolake/review-relay` at its Release (`[extensions."statiolake/review-relay"]`; nothing is bundled) **As built** (DevHub `review-ext`; review-relay `devhub-review-ext`): the tab, `main/review/*`, `model/review.ts`, the side IPC, preload and CSS, `SideTab`'s `"review"`, `show_review` and the review member messages are removed; a state file's `side_tab = "review"` is read as `page:statiolake/review-relay`; `show_review` in `[keybindings]` is refused with a hint naming `show_page:statiolake/review-relay`, and the three texts in `[orchestrator.texts]` with one naming `[review]` in `editor-settings.toml`. The conversion is `main/extensions/reviewMigration.ts`, run before any part reads storage (main's storage calls wait for it): each entry to `ReviewState` v1 under `review` and its marks under `devhub-import` (`{ version: 1, ref, diffs }`), which the extension's `machine` part gives to its core's import at its start and empties; DevHub deletes the ref and the key when `diffs` is empty (on the key's write and at each start), and `review.json` once every entry is written; what is dropped is logged with its content and said once at startup (`review.md`, "From the Review tab"). With it, the task entry contribution point (`command.task`, `editor-extensions.md`, "Task entries") and `pages.show`, for review-relay's 差分を開く. Left: a review-relay release for API 2 with them (none is tagged), pinned in the person's settings before this lands on main                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | the files named, `model/config.ts`, `model/injectedTexts.ts`, `main/orchestrator/memberMessages.ts`, `docs/review.md`, `docs/settings.md` | the conversion of a `review.json` and its marks; the old keys' diagnostic; no reference to the removed files left                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | RV3                                                |

### Extensions: the rest (after RV)

| Id   | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Files                                                                                                                                | Tests                                                                                                                                                                                                                                                                                                                                             | Needs     |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| XT13 | —      | **Dropped** (decision 26): the `chart` component, built in `67971508` and removed. DevHub ships only contribution points that blend into the UI it manages; a chart is drawn by the extension in its own frame with its own library                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | —                                                                                                                                    | —                                                                                                                                                                                                                                                                                                                                                 | —         |
| XT14 | Opus   | Web frames: `devhub-frame:` in main asking the page, the page asking the serving part over the mesh, the sandbox and CSP, the frame script (theme variables, `post`/`onMessage`, `<C-w>` and `<Esc><Esc>` back) **As built** (`editor-extensions.md`, "Web frames: the wire"): `frames.serve` a call holding a subscription (`frames.read`), the served id stable per extension, role, Workspace and directory; `frame/read`, `frame/message`, `frame/post`; `WebFramesBridge` (`EditorBridge.frames`, `PageHostBridge.frames`), `installWebFrames`; the broker's half in `extensionHost/broker/frames.ts`; `<CR>` enters a frame. Left: a theme change shows on the frame's next load; the Editor placement's frame keys are not checked in Electron                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `main/shell/framesProtocol.ts`, `page/extensionPage/Frame.tsx`, `src/extensionHost/frames.ts`                                        | Electron: a frame from a part's directory on a fake host, keys out of it, no network                                                                                                                                                                                                                                                              | XT6       |
| XT15 | Opus   | The rest of the Editor API: `documents`, `read`, `edit` (versions, one undo step, E21), `onDidChange`, `decorations` (roles), `diagnostics` (joined with LS2's), `listBuffer` with `append`/`follow`, files named in the part's place **As built** (`editor-extensions.md`, "The Editor API"): the broker's `BrokerEditor` (`extensionHost/broker/editor.ts`) asks the Workspace's Editor page (`editor/*`, answered by `page/extensionEditor.ts`); a toolchain part's files through main's `ext/paths`. Versions are the hosts' (`PageHosts.version`) everywhere, `ui.active` included (it said Monaco's version before). With no Editor page `documents` is empty, `read` is the disk's (main), `edit` and `listBuffer` are refused; decorations and diagnostics are kept by the broker and given to each Editor page that attaches, cleared when the extension is configured away. A decoration's `hover` joins `K` (Monaco's mouse hover is off); role colours are `--devhub-editor-role-*` from `extensionRoles`. `ExtensionDiagnostics` is keyed by extension and source. `open`'s `split` is built (`EditorOpenWire.split`: `:sp`/`:vs`/`:tabe`'s places). **For DK3**: `listBuffer` needs the Workspace's Editor page (refused before it exists; show the Editor first), its id dies with that page, and `follow` keeps only windows already on the last line there. **Left**: the Electron check of decorations drawn and a following window. | `page/extensionEditor.ts`, `session/*` (list append)                                                                                 | each method through a fake part; a version refused; follow                                                                                                                                                                                                                                                                                        | XT3, LS2  |
| XT16 | Sonnet | `workspaces.attach`: `attachContainer` (CW3) through the broker, granted at approval to a local part (the Docker extension's `ui` part), by a per-host grant to a remote one **As built**: `workspace.attachContainer(id, ref)` is forwarded by `BrokerServices` to main (`ext/service`) like `terminal.run`: a part's own Workspace is allowed, any other needs `workspaces` too (so a `ui` part, which has no Workspace of its own, needs both `workspaces` and `workspaces.attach`); main's `ExtensionServices` parses the ref (`name`, `compose` or `devcontainer`) and calls the new port `attachContainer`, wired to `AppController.attachContainerRef`, so DevHub finds and checks the container as the quick pick does and a refusal reaches the part. The `folder` argument is refused as not supported yet. Removed from `NOT_BUILT`. Also fixed: the broker's subscription key now holds the connection's Workspace (the same extension's part in two Workspaces overwrote one subscription, e.g. `frames.serve`); a part's `frames.serve` of the same directory again answers the first call instead of adding a subscription                                                                                                                                                                                                                                                                                                              | `main/extensions/services.ts`                                                                                                        | attach through a fake part; a remote part refused without the grant                                                                                                                                                                                                                                                                               | XT10, CW3 |
| LS14 | Opus   | A `ui` part's server: the LSP client in the UI host on this Mac, started by DevHub from the manifest (approval as `host.exec`), `doc/*` from every Editor page over its port, URIs the machine's paths with no `PathMap`, merged by X4 **As built** (`editor-extensions.md` "What the client does"): main's `uiServersWire` (approved or bundled `ui` parts' servers; `${extension}` here, `${node}` this Mac's Electron as Node through `ExtensionHostsPorts.uiNode` and `LspServerConfigWire.env`, also for `partServersWire`; `${root}` refused), sent again live as `host/servers` after `reconfigure` and each approval (`LspClient.reconfigure`); the UI host's client given `folderOf` (`host/folder`): one server per name fed by every page (`attachPage(rpc, workspace)`), its workspace folders the Workspaces holding its documents (`setFolders`, `didChangeWorkspaceFolders` when the server takes it), one document per path (a second page's refused, said), messages to the pages holding its documents; `ctx.languages` for a `ui` part over an in-process port (`localChannels`, `ExtensionHost.connectBroker`, `Broker.attachUiServers`, `BrokerLanguages.attachUi`); not suspended with a Workspace. `page/hosts.ts` unchanged. Tests: `client.test.ts`, `broker.test.ts`, `servers.test.ts`, `hosts.test.ts`, the Electron test (the real UI host, `${node}`, two pages)                                                         | `src/extensionHost/lsp/*`, `page/hosts.ts`                                                                                           | a fake server in the UI host fed by two Editor pages; an SSH Workspace's paths passed unchanged                                                                                                                                                                                                                                                   | LS1, XT3  |
| LS15 | Opus   | Language servers from mason-registry (decision 20): `[editor.language_servers.<name>] package`/`version`; the registry release (its latest since decision 21); the place's target; github/generic/npm installed here (and pypi since decision 22), the rest refused; the sha256 lock; delivery by digest **As built** (`editor-extensions.md`, "Language servers from mason-registry"): `main/languageServers/` (`fetch.ts` the only download URLs, `registryFeed.ts` the latest release (decision 21), `registry.ts` recipes, `target.ts`, `expr.ts`, `archive.ts` tar/zip/gz in Node and the delivered tar, `npm.ts`, `lock.ts`, `packages.ts` `LanguageServerPackages`), `deliverArchive` in `extensions/deliver.ts`, `languageServersWire(editor, roles, place, packages)` async, `LspServerConfigWire.unavailable` (the host fails the server with it), `LanguageServerConfig.package`/`version`, the settings window showing the package, `bundledBinaries.test.ts`'s third exception, `LICENSE.mason-registry`. Left: an Update button in the settings window; `.tar.xz`; a check against real npm and real release assets (refused in the agent's sandbox)                                                                                                                                                                                                                                                                                     | `main/languageServers/*`, `extensions/deliver.ts`, `extensionHosts/servers.ts`, `model/config.ts`                                    | target matching (mason's first match), recipes and refusals, the registry's latest release against a fake GitHub, the lock's refusal, archives, installed and run here, delivered to the fake SSH host and the fake container, npm with its platform flags, a skipped script said and a native build refused (`languageServers/packages.test.ts`) | LS1, XN   |
| LS16 | Opus   | Gaps from porting the master's Neovim LSP setup: every Monarch grammar Monaco ships, and DevHub's own `json`/`jsonc`/`toml`/`nim` and `terraform`/`terraform-vars`/`hcl` ids; glob `root_markers`; `root_required`; per-server `disable` of LSP features **As built** (`editor-extensions.md`, "Languages, roots and feature switches (LS16)"): `monaco/load.ts` (the imports, `registerLanguage`), `monaco/grammars/{nim,json,toml}.ts`, `languageForPath` (exact name, then the longest extension), `rootOf` with globs and `#serverFor` answering none under `rootRequired` (`lsp/client.ts`), `clientCapabilitiesWithout`/`disabledFeatures` (`lsp/convert.ts`) and the server's masking and refusal (`lsp/server.ts`), `LSP_CLIENT_FEATURES`/`isRootMarkerGlob` and `LspServerConfigWire.rootRequired`/`disable` (`ipc/extensionHost.ts`), `LanguageServerConfig.rootRequired`/`disable` (`model/config.ts`), the reference, the settings window's help. Left: ids that differ from LSP's own (`shell` is LSP's `shellscript`; `.tsx`/`.jsx` are `typescript`/`javascript`, not `typescriptreact`/`javascriptreact`); `Dockerfile.*`-style names (Monaco's `filenamePatterns` are not read)                                                                                                                                                                                                                                                       | `monaco/load.ts`, `monaco/grammars/*`, `monaco/languageConfig.ts`, `extensionHost/lsp/{client,server,convert}.ts`, `model/config.ts` | `monaco/languages.test.ts`, `model/config.test.ts`, `lsp/client.test.ts` (LS16), the Electron "language facts" case                                                                                                                                                                                                                               | LS1, LS15 |

### Copilot

| Id  | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Files                                                  | Tests                                                                                          | Needs                     | Repo                            |
| --- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------- |
| CP1 | Opus   | Ghost text in DevHub: `InsertContext.inline` over `inlineCompletion` providers, Monaco's inline completions driven by commands, one cursor only, the debounce, `<Tab> <D-Right> <M-]> <M-[> <D-]> <D-[> <C-]>`, `didShow`/`didPartiallyAccept`/accept command hooks for the provider, cancel on move and mode, `.` logging the text **As built** (`editor-extensions.md` "Copilot"): `insert/inline.ts` (the keys, `request()` from typing, the cancel on a move, a second cursor and the mode, `acceptedLog`), `page/inline.ts` (`registerInline`, `windowInline`, `DEBOUNCE_MS` 75), `inlineInternals` in `monaco/load.ts`; the port's `accept(part): AcceptedItem \| undefined`, `Requests.inlineCompletion` (`InlineItem`, `InlineCompletions`; `Feature` no longer names it apart), `HookContext.inline`, `MERGE.inlineCompletion`, `PageHosts.inlineEvent`; the wire's `lsp/inline` and `LSP_INLINE_EVENTS` (`devhub/inlineCompletion/didShow`, `didPartiallyAccept`, to the server's parts through `LanguageServer.tellParts`, never to the server), `textDocument/inlineCompletion` with the version and `formattingOptions`; an accepted item's command through `executeCommand`; Monaco's unhandled `CancellationError`s dropped before the page's root failure handler (`ignoreMonacoCancellations` in `monaco/load.ts`, called by `page/main.tsx`); tests `insert/inline.test.ts`, `hosts.test.ts`, `convert.test.ts`, `client.test.ts` and the CP1 case of `editor-under-electron.mjs`. Left to CP2: `debounce_ms`, `enabled_languages` | `insert/inline.ts`, `page/inline.ts`, `monaco/load.ts` | `.` after accepting; partial accept length; cancel; Electron: ghost text drawn in the theme    | LS1, XM                   |                                 |
| CP2 | Sonnet | The extension (`editor-extensions.md` "Copilot"): one `ui` part declaring the server (the pinned npm `dist/` vendored under `server/`, run on Electron as Node by LS14; the master's decision 2), initialize options, `didChangeConfiguration`, `didFocus`, status, sign-in and out on its page, `showMessageRequest`, `:Copilot`; check and record in `editor-extensions.md` whether the server reads `workspaceFolders` and that an absent folder (an SSH Workspace's) costs no error **As built** (`editor-extensions.md` "Copilot"): in DevHub, a manifest server's `initializationOptions`/`settings` with `${devhub.version}`/`${extension.version}`, a server's `window/showDocument` of a web page through `openEditorLink`, `languages.setStatus` (`ServerStatus`, `serving`, protocol 4); the extension's first slice in `statiolake/copilot.devhub`. Left: `debounce_ms`, `enabled_languages`, the per-buffer `:Copilot` toggle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | the new repository                                     | a fake server answering the README's messages; the real server with a folder absent on the Mac | CP1, LS14, XT7, XT11, XS4 | statiolake/copilot.devhub (new) |

### Re-made extensions (after Review)

Docker is one repository of its own, its logic written again on the
standard library with `statiolake/vscode-docker-container` read as a
reference only. Pahcer shares its logic core: `statiolake/pahcer-ui`, renamed
from `statiolake/vscode-pahcer-ui`, holds `core/`, `vscode/` and `devhub/`.

| Id  | Model  | Scope                                                                                                                                                                                                                                                                                                                                                                                                      | Needs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Repo                           |
| --- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| DK1 | Sonnet | The new repository: `@devhub/api` at a DevHub tag, the bundle with `@devhub/api` external, the release workflow building `devhub-extension.tgz`; a `machine` part listing and acting on the machine's Docker through `std/docker` (reimplementing what `vscode-docker-container`'s `dockerCli.ts`, `busy.ts`, `resources.ts`, `refreshScheduler.ts` and `tree.ts` do, read as a reference)                 | RV4, XS3 **As built** (statiolake/docker.devhub, root layout, `ee05f40`; `@devhub/api` pinned at devhub `dc6b59c7` by git commit, decision 17 on hold): `manifest.json` (`activation: ["page","command"]`, `page` `side`, palette `refresh` and `prune`, a `ui` part and a `machine` part with `node.exec` `docker` and `/bin/sh`, capabilities `terminal`, `editor.write`, settings `interval`, `log_tail`), `build.mjs`, `scripts/devhub-bundle.sh` (esbuild alone) and `devhub-extension.sh`, CI and release workflows needing no secret (`setup-node` with `package-manager-cache: false`). Machine part: `docker.snapshot` (containers with Compose's labels, resources; a daemon that does not answer or a missing docker is `{ kind: "unavailable", message }`, anything else throws), `docker.container`, `docker.compose`, `docker.prune`; tested against a `docker` that is a script. **Left**: nothing run against a real daemon | statiolake/docker.devhub (new) |
| DK2 | Sonnet | A `ui` part drawing the page of `editor-extensions.md` "Docker Containers" with `std/pages` (sections, rows, actions, menus, asks)                                                                                                                                                                                                                                                                         | DK1, XT7, XT10, XS2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | statiolake/docker.devhub       |
| DK3 | Sonnet | Logs (`listBuffer` with follow), Execute Bash (`terminal.run`), Use as This Workspace's Container (`attachContainer`), copy name; a README in `docker-container.devhub` pointing here, for the master to archive it                                                                                                                                                                                        | DK2, XT15, XT16                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | statiolake/docker.devhub       |
| PH1 | Sonnet | The master (or this task, given the rights) renames `statiolake/vscode-pahcer-ui` to `statiolake/pahcer-ui`. Then a pnpm workspace: ports for `pahcerAdapter.ts` (`TaskRunner`) and `gitAdapter.ts` (`UiPort`, `DiffPort`), `core/` without `vscode`, `vscode/` the VS Code extension through them, working, its tests unchanged, the VSIX released as before                                              | RV4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | statiolake/pahcer-ui           |
| PH2 | Sonnet | `devhub/` on the standard library: the ports implemented with `std/exec` and `std/watch`, a `toolchain` part (`pahcer run` through `terminal.run`, results), a `ui` part with the page (init, run options form, results list by execution or seed, sort, comments, open files, diff as a `listBuffer`) with `std/pages`, the release workflow building `devhub-extension.tgz` beside the VSIX from one tag | PH1, XT7, XT8, XT10, XT15, XS1, XS2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | statiolake/pahcer-ui           |
| PH3 | Sonnet | The comparison in Pahcer's own `frame` in the `split`, drawn with its own chart library (as its VS Code webview does with Chart.js), the series from the core's aggregator and expressions; DevHub ships no chart (decision 26)                                                                                                                                                                            | PH2, XT14                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | statiolake/pahcer-ui           |
| PH4 | Sonnet | The visualizer as a `frame`: `frame.serve(".pahcer-ui/visualizer")`, seed and files by `frame.post`                                                                                                                                                                                                                                                                                                        | PH2, XT14                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | statiolake/pahcer-ui           |

### Last (phase 2)

- **ST2** (Sonnet): a visual-stability scenario, `editor-lsp`. It covers a
  float opening and closing, the completion menu, ghost text appearing and
  accepted, and a page's list updating at its poll, with no intermediate
  frame, and the Review tab's `diffView` refreshing as a file changes.
  Needs LS4, LS10, CP1, XT7, RV2.
- **QA2** (on a Mac): IME composition with the completion menu and ghost
  text, `<D-]>` and `<D-Right>`, Copilot sign-in, a Workspace on an SSH
  host with a container (servers in it, a container file, `:!` there and
  `:machine !` on the host), Copilot's ghost text in that SSH Workspace
  with no token on the host, and the Review extension on it (a comment
  sent, `e` to the Editor and `:Review` back at the same lines). Needs
  everything above.

### Left in the extension mechanism

What the built parts of `editor-extensions.md` do not do yet, by the
section of the spec that describes them. An item goes when it is done (the
spec then says it) or dropped.

**Language servers from mason-registry**

- The settings window shows a server's package and version but
  has no "update available" and no Update button yet (the extensions'
  shape would serve). A pypi package with no wheel (an sdist only) is
  refused rather than built. `.tar.xz` packages wait for an xz reader. The checks above against real
  packages. Go packages: not built with a real `go` against the network
  here; Go's telemetry (Go 1.23+) may still write counters under the
  person's config directory (`go env GOTELEMETRYDIR`); a build that times
  out may leave its `go` running on the place and its `.building`
  directory and log behind; a place's Go area is never cleaned (old
  versions' builds stay); the first build on a place holds up that place's
  other servers, which `host/configuration` answers together, for up to
  9 minutes; the person's `GOFLAGS` (and a dev container's `remoteEnv`)
  could hold `-toolexec` or put a folder of the repository on the PATH.
  The recipe count above (354 of 608) predates golang and is stale.

**What the client does**

- "A change takes effect at the next host start, and the page
  says so": the host reads its servers at its start, but the page does not
  yet say so when the settings change. Lifecycle's "Start" rule (a
  Workspace's hosts only once a buffer of a configured language opens),
  which X4 left to LS1, is not built: every page has its hosts from its
  start; the page would need the configured languages before any host
  runs. A directory the watcher cannot watch (the inotify limit, a
  permission) is said in the servers' logs, and the rest is still watched.
  (Measured on DevHub's checkout with its `node_modules`: Node's recursive
  watch held the event loop 4.5 s and took 25 561 inotify watches; the
  root watcher, 147 watches and no stall over 13 ms.)

**What the client does**

- A Workspace's folder that changes while its page is attached
  is not followed (its pages are attached again with a new UI host or
  page). Copilot's own messages (sign-in, status, `didFocus`) are CP2's,
  through `ctx.languages`.

**The edit applier**

- No Electron test drives a server's edit through a real page
  (the applier is tested over a fake controller, the host's side against
  the fake server and pyright's rename). A load waits for the read with no
  deadline of its own (a `workspace/applyEdit` has the host's). LS8: a
  server's `workspace/applyEdit` during `gra`'s `executeCommand` wait moves
  the buffer's version, which fails the wait ("buffer changed while
  waiting"); `executeCommand`'s answer should not be checked for a stale
  buffer (it carries no text), so its wait needs the stale check off.
  LS9 (built): formatting answers `TextEdit[]` for the current buffer,
  applied with `ctx.edit`.

**The settings tree**

- The Editor's own save of either file (and an external edit)
  told at once; the Settings window showing a Workspace's settings.

**File kinds and `when`**

- `files:<kind>` as an activation event (VS Code's
  `workspaceContains`, level-triggered) and `workspace.files(kind)` for parts
  (the tracker already has the paths) are additive when an extension needs
  them. An Electron check of a tab coming and going with a file. An `editor`
  page's `when` is checked by `show_page` and the palette; the Editor's own
  page list is not filtered. The Settings window does not show a kind's
  state.

**An Editor extension's commands**

- `palette` entries are not DevHub palette rows yet: the palette
  is the static `COMMANDS` table of the shell (`model/commandLineEntries.ts`)
  and a dynamic row needs an id space and a way for main to run a
  subcommand in a Workspace's broker. Tests: `broker.test.ts`,
  `cmdlineComplete.test.ts`.

**An Editor extension's commands**

- `command/run` for a command whose `command.part` is `machine`
  or `toolchain` needs that Workspace's hosts, which today start only with
  its Editor page (decision 16 changes that); Review's part is `ui`. Electron
  has not seen a palette row run; a Workspace without a
  ready Editor says so for info and log.

**Drawing a page, and its surfaces**

- An Electron check of a real `ui` part rendering and of the
  badge waits for XT4's runner (`part/runUi`); the side tab by its chord
  in the app needs a configured page-host-page extension in `test/app`'s
  fixture, not built here (the chord's routing is checked in
  `keyRouter.test.ts`, the tab's strip, badge and keys in jsdom). The
  broker's tests drive render and badge with a fake `ui` part. A part that goes
  `down` leaves its pages as they were drawn (no message on the page yet).
  The built-in レビュー tab still has `Cmd+Q Cmd+R`; Review's page has no
  chord of its own now (decision 13).

**Lists: sections and rows**

- `icon` (a codicon name) on rows and buttons is not drawn (no
  codicon font in the page renderers yet); the quick pick of the Editor
  window is checked in jsdom, not in Electron.

**Splits, forms and tables**

- `icon`s, a table's `/` filter and
  sort reported to the part, and following a markdown link (no `openLink`
  yet); Electron checks of a real `ui` part (XT4's runner).

**Placements: the right area and the Editor**

- `{ file }` sources; a thread's `fromLine` drawn as a range;
  read-only Vim and the actions (XV1); getting back into the composer by
  keys other than `i` (XV1's). Both done: "A view's keys: the view mode".

**A page is a pane**

- An Electron check of the command itself (the harness has no
  main-process chord path); the Settings window and `--tell command list`
  listing a page's command.

**Web frames: the wire**

- The theme's variables are the ones when the HTML was served: a
  theme change shows on the frame's next load. `dns-prefetch` is outside
  CSP (not checked). The Editor placement's frame keys are wired
  (`EditorController`'s `onLeaveFrame`) but checked in Electron only in the
  right area. A file goes through JSON as base64 (and a remote part's over
  the link, whose frame is 64 MiB at most).

**The broker's messages**

- The palette's info and log rows are the broker's `ext/info` and
  `ext/log` on the page's port to the UI host; the ex commands and the
  `list` buffer are the page's (XT5/XT6), through X4's `PageHosts`
  (`page/hosts.ts`), which has no request to the UI host's end yet. The runner (XT4)
  answers `part/runUi` by connecting a `uiPart` port and the Worker answers
  `part/activate`, `part/call`, `part/event` with `context.ts`.

**Copilot**

- `debounce_ms` and `enabled_languages` are CP2's settings; the
  page's debounce is the fixed 75 ms until CP2 needs it set.
