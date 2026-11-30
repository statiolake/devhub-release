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
  (`COMMAND_LINE_INPUT`; a paste is one line; 'incsearch' through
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
  quote_number`: `% ( ) \` / ? n N { }`, and `* # g* g#`, which search
  as `/` does in Vim's `normal_search`; M5, M6, S1, S2 and K1 set it on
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

| Id | Scope | Files | Port from |
| --- | --- | --- | --- |
| M1 | `h j k l <BS> <Space>` arrows, `0 ^ $ g_ \| gM`, curswant as a pixel x (`wantX`, through `View`), 'whichwrap' `b,s` | `motions/char.ts`, `motions/line.ts` | "h j k l and counts", "line motions" |
| M2 | `w W b B e E ge gE`, by script; `cw`/`cW` as `ce`/`cE` and `dw` at the end of a line (Vim's own place for them: the `w` motion sees `ctx.operator`) | `motions/word.ts` | "word motions", the "words end where the script changes" suite |
| M3 | `gg G {N}G + - _ <CR>`, 'startofline' off | `motions/file.ts` | "line motions" |
| M4 | `f F t T ; ,`, an IME commit as the character | `motions/find.ts` | "f t F T ; ," |
| M5 | `%` and `{N}%` (one key, one entry: `absolute` with a count), `[( [{ ]) ]}` (skipping quoted brackets) | `motions/bracket.ts` | "% matches brackets across lines" |
| M6 | `( ) { } [[ ]] [] ][` | `motions/block.ts` | — |
| T1 | `iw aw iW aW is as ip ap`, counts, visual extension | `textObjects/{word,sentence,paragraph}.ts` | "text objects", "take counts" |
| T2 | `i" a" i' a' i\` a\`` | `textObjects/quote.ts` | "text objects" |
| T3 | `i( a( ib i{ iB i[ i<` …, counts | `textObjects/bracket.ts` | "text objects take counts" |
| T4 | `it at` | `textObjects/tag.ts` | — |
| O1 | `d c y`, `dd cc yy` (the forced motions and `:help exclusive-linewise` are `targets.ts`'s: O1 tests them through its operators), the numbered and small-delete registers | `operators/{delete,change,yank}.ts` | "operators with motions and counts", "dd yy p P" |
| O2 | `> < >> <<` ('shiftwidth'), `=` (keep the previous line's indent until LSP) | `operators/shift.ts` | "> and <" |
| O3 | `gu gU g~ g? guu gUU g~~ g??`, `~` and 'tildeop' (two entries on `~`, an action and an operator, each `when` the option is off or on) | `operators/case.ts` | — |
| O4 | `gq gw gqq gww` at 'textwidth' (79 when 0), `J gJ` | `operators/format.ts`, `actions/join.ts` | "o O A I x r J" (J) |
| A1 | `x X <Del> s S r r<CR> C D Y` (`X s S C D Y` are aliases, as `x` is) | `actions/simple.ts` | "o O A I x r J" |
| A2 | `p P gp gP ]p [p ]P [P`, spread over N cursors | `actions/put.ts` | "dd yy p P with counts" |
| A3 | `i a I A gi gI o O` (o/O through the host's newline), counts | `actions/insertEntry.ts` | "o O A I x r J" |
| A4 | `CTRL-A CTRL-X`, 'nrformats' `bin,hex` | `actions/increment.ts` | — |
| A5 | `R` replace mode, `<BS>` restoring | `insert/replace.ts` | — |
| A6 | Insert `CTRL-W CTRL-U` (undo break first) `CTRL-H CTRL-R{reg} CTRL-O CTRL-T CTRL-D CTRL-E CTRL-Y CTRL-A` | `insert/keys.ts` | — |
| U1 | Display motions and scrolling, all through `View` (view lines, not model lines): `gj gk g0 g^ g$ gm`, `H M L`, `CTRL-Y CTRL-D CTRL-U <PageUp> <PageDown> zt zz zb z<CR> z. z-` (`CTRL-E CTRL-F CTRL-B` are Wave P's keys, as in the master's Neovim). Tested on the fake monospace view; F7's Electron tests cover real wrapping | `actions/scroll.ts`, `motions/display.ts` | — |

### Wave 2: each task after the wave 1 tasks it names

| Id | Scope | Files | Needs |
| --- | --- | --- | --- |
| V1 | `v V`, `o`, `gv`, `{count}v`, operators and actions on the selection, `:` with `'<,'>` spans | `actions/visual.ts` | O1 |
| V2 | `<C-v>`, `O`, `$`, block `I A c r d y p`, block registers, block to N cursors; after a block insert `<Esc>` keeps the N cursors and a second `<Esc>` collapses them (`editor.md` decision 3) | `actions/visualBlock.ts` | V1, A2, A3 |
| V3 | Visual `J gJ u U ~ r p P > < = gq * # @` | `actions/visualMisc.ts` | V1, O2–O4 |
| S1 | `/ ? n N`, offsets, the JS regex table, `E383`, ignorecase/smartcase, wrapscan, history; port the pattern suite of `vimText.test.ts` (`regexError`, `patternMatchCase`) | `core/search.ts`, `motions/search.ts` | M1 |
| S2 | `* # g* g# gd gD gn gN`, word under the primary | `motions/searchWord.ts`, `textObjects/searchMatch.ts` | S1, M2 |
| S3 | hlsearch / incsearch / CTRL-L / `:noh` decorations | `actions/highlight.ts` | S1 |
| K1 | Marks `m{a-zA-Z}`, the special marks, following edits, uppercase file marks | `actions/marks.ts`, `motions/mark.ts` | F8 |
| K2 | Jump list `CTRL-O CTRL-I <Tab> :jumps`, change list `g; g, :changes` | `core/jumps.ts`, `actions/jumps.ts` | K1 |
| R1 | `.` over every kind: a visual repeat by amount, `"1p...`, a count replacing the count | `core/repeat.test.ts` (additions) | O1, A1–A3, V1 |
| R2 | Macros: `q{reg}` recording keys and commits, `@ @@ @: Q`, counts, visual `@`, stop on failure | `actions/macro.ts` | R1 |
| MC1 | `gb gB <D-d> <D-S-l> <D-M-Down> <D-M-Up>`, Esc collapsing, Alt+click | `actions/multiCursor.ts` | S2 |
| W1 | `CTRL-W` keys of `editor.md` (h j k l w W p t b s v n c q o = _ \| + - < > H J K L T x r) | `actions/windows.ts` | F8, F9 |
| B1 | `gt gT {N}gt`, `]b [b ]B [B`, `CTRL-^` | `actions/tabsBuffers.ts` | F8 |
| SU1 | vim-surround: `ds cs cS ys yS yss ySS S gS`, one undo step, `.`, N cursors. **As built**: the tag is character arguments up to `>` or `<CR>` (`editor.md` "Character arguments of variable length"); visual `S` is no longer V1's `visualChangeLines`; `ySs` is not bound (it would make `yS` a prefix in `y`'s table); a `T` tag is read again at `.` | `operators/surround.ts` | T1–T4, R1 |
| F1d | Folding `zo zO zc zC za zA zv zR zM zj zk [z ]z` on Monaco's indentation folding (import `features/folding/register.js` in `monaco/load.ts`, the one place features are loaded) | `actions/fold.ts`, `monaco/load.ts` | U1 |
| G1 | GUI clipboard keys `Cmd+C/X/V` by mode, `Cmd+A`, `Cmd+S`, `Cmd+F` | `actions/gui.ts` | F6, V1 |

### Wave P: the file finder, live grep and the file tree, after F10

The master's Neovim (dotfiles `neovim/lua/plugins/{interface,core}.lua`,
`lib/grep.lua`) is the model: snacks' `files` and `grep` pickers and
nvim-tree. Not feature-rich: what that setup uses, nothing more. The keys
are the dotfiles' normal-mode keys and replace Vim's there: `<C-e>` files,
`<C-f>` live grep, `<C-t>` buffers, `<C-s>` resume the last picker,
`<C-b>` / `<M-e>` the file tree.

| Id | Scope | Files | Needs |
| --- | --- | --- | --- |
| P0 | Search on the Workspace's machine: `listFiles(root)` and `grep(root, pattern, glob?)` through `Runtime.spawnStream` with DevHub's own ripgrep, `Runtime.rgProgram()` (the one in the app, `out/rg`, for a local Workspace; the one delivered to `~/.devhub-server/rg/<version>` for an SSH Workspace, `docs/remote-ssh.md`; never the PATH's or the host's own, as for tmux; a build or host without it is an error with the reason, which the picker shows). Files: `rg --files --hidden --no-ignore-vcs -g '!{.git,node_modules,target,.mypy_cache,__pycache__}'`; grep: `rg --vimgrep --sort=path` with the same filters. Streamed, cancelled when superseded, capped (a count shown when capped). An `EditorBridge` method pair and its contract tests (local runtime and the contract fake) | `main/editorHost/search.ts`, `ipc/contract.ts` | F10 |
| P1 | The picker: VS Code's Quick Open look (a query field at the top of the windows, rows of a file glyph, the base name and its folder dimmed, the matched characters emphasised, a preview beside them), a pure fuzzy matcher with match positions (`core/fuzzy.ts`, smart case, path-aware scoring: basename first), the preview as a read-only Monaco on the file with the line revealed. Keys: typing edits the query (insert-mode keys of the input), `<C-n> <C-p> <Down> <Up>` move, `<CR>` opens in the current window, `<C-v> <C-x>` in a split, `<Esc>` closes. Sources: files (`<C-e>`, from P0, fuzzy-filtered in the page), buffers (`<C-t>`), resume (`<C-s>`, the last picker with its query and selection) | `page/picker/*`, `core/fuzzy.ts` (the keys are the page's, taken before the engine as FT1's `<C-b>` is: the session port reaches no page UI) | P0, F8, F9 |
| P2 | Live grep (`<C-f>`): each change of the query reruns P0's grep (debounced; the old run cancelled), `pattern -- -g glob` as `lib/grep.lua` parses it, rows `path:line:col text` with the match highlighted, `<CR>` opens at the match. `<C-q>` sends the query as a whole grep to a result list buffer (read-only, `<CR>` jumps; the quickfix list itself is later) | `page/picker/grep.ts` | P1 |
| FT1 | The file tree: a left pane of the Editor page, toggled by `<C-b>` / `<M-e>`, focus moves with `CTRL-W h/l` (W1) or the same keys. Lazy `readdir` through the Runtime, refreshed by F10's watcher, dotfiles shown (nvim-tree `git.ignore = false`), indent markers, folder and file glyphs. Keys: `j k` move, `l` (closed folder: open; open folder: go into it; file: open), `h` (open folder: close; else: go to the parent and close it), `<CR>` / `o` open, `;` `+` `<C-CR>` make the node the root, `-` root up, `q` closes, `a` create (a trailing `/` makes a folder), `r` rename, `d` delete (asked in the quick pick), `R` refresh, `/` filter by name. Width kept per Workspace. **As built**: `page/fileTree/model.ts` (pure state and keys; also `gg G`, `<C-w><` `<C-w>>` resize, `<Esc>` clears the filter), `tree.ts`, `FileTree.tsx` (VS Code's Explorer look; a click opens, the sash drags the width), CSS in `editor.css`; main: `EditorFiles` `list` `create` `rename` `remove` `watchDirectories` (an `fs.watch`, or the poll), the questions through the quick pick (`askEditor` → `picker.ask`), the place in `editor-sessions.json` (`trees`, `EditorStartWire.tree`). `CTRL-W h` past the windows' left edge is `SessionPort.pastEdge`, which the controller answers with the open tree (`leftOfWindows`, focused once the command settles). No registry entry reaches the page otherwise, so `page/main.tsx` routes the keys: the tree's while its pane has the focus, and `<C-b>` in normal mode with nothing pending. `<M-e>` never arrives: keys are named by character, and Option+e is a dead key on a Mac and `e` on Linux. A rename moves the buffers under it to the new path. Gap: a local symlink to a directory lists as a file (`Runtime.readdir`) | `page/fileTree/*`, `main/editorHost/files.ts` (create, rename, delete) | F10, F9 |

### Wave E: ex commands, after F11. All tasks are parallel

| Id | Scope | Files | Needs |
| --- | --- | --- | --- |
| E1 | `:s` with flags `&cegiInp#lr` and the `c` question, `:& :&& :~ &`, `:g :v`, inccommand preview; port `vimText.test.ts`'s `parseSubstitute` / `parseGlobal` cases | `ex/commands/substitute.ts`, `ex/commands/global.ts` | S1 |
| E2 | `:d :y :m :t :co :j :> :< :pu :norm :sort :{n} :undo :redo :ma :k :reg :di :marks := :ret :le :ri :ce :@` | `ex/commands/lines.ts`, `ex/commands/info.ts` | R2 (`:norm`) |
| E3 | `:w :w! :w {f} :w >> :[range]w :wa :up :sav :r :e :e! :ene`, file names with `%` modifiers and `~`, completion of the typed directory, `ZZ ZQ` | `ex/commands/files.ts`, `core/fileNames.ts` | F10 |
| E4 | `:sp :vs :new :vne :q :q! :wq :x :clo :on :qa :qa! :wqa :xa :tab* :b* :ls :bd :bw`; `:qa` back to an empty editor; `:restart` (reload the page, keeping the session and unsaved buffers through F12) | `ex/commands/{windows,tabs,buffers}.ts` | F8, F9, F12 |
| E5 | `:set` (every form: `no` `inv` `!` `?` `&` `=` `+=` `-=`), the option table, `[editor.options]` | `ex/commands/set.ts`, `options/*.ts` | F11 |
| E6 | `:! :{range}! :r ! :[range]w !`, `%` and `!` expansion, CTRL-C cancel, output in the pager; port `vimText.test.ts`'s `expandShellBang` / `expandShellPercent` cases | `ex/commands/shell.ts`, `main/editorHost/shell.ts` | F10 |
| E7 | Command-line Tab completion and its menu (commands, files, options, buffers), shown as you type | `core/cmdlineComplete.ts`, `page/CompletionMenu.tsx` | E3, E5 |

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

| Id | Model | Needs | Repo |
| --- | --- | --- | --- |
| XN | Opus | — | |
| XD | Opus | — | |
| CW1 | Opus | — | |
| CW2 | Opus | CW1, XD | |
| X1 | Opus | XN, XD, CW1 | |
| X2 | Opus | — | |
| X3 | Opus | — | |
| XM | Opus | — | |
| X4 | Opus | X1, X3 | |
| X5 | Sonnet | — | |
| X6 | Sonnet | — | |
| CW3 | Sonnet | CW2 | |
| CW4 | Sonnet | CW2 | |
| CW5 | Sonnet | CW2 | |
| CW6 | Opus | CW2, X4 | |
| CW7 | Opus | CW3 | |
| CW8 | Sonnet | CW2 | |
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
| XT13 | Sonnet | XT6 | |
| XT14 | Opus | XT6 | |
| XT15 | Opus | XT3, LS2 | |
| XT16 | Sonnet | XT10, CW3 | |
| XS3 | Sonnet | XS1, CW2 | |
| XS4 | Sonnet | XS1, LS1 | |
| LS14 | Opus | LS1, XT3 | |
| CP1 | Opus | LS1, XM | |
| CP2 | Sonnet | CP1, LS14, XT7, XT11, XS4 | statiolake/copilot.devhub (new) |
| DK1 | Sonnet | RV4, XS3 | statiolake/docker.devhub (new) |
| DK2 | Sonnet | DK1, XT7, XT10, XS2 | statiolake/docker.devhub |
| DK3 | Sonnet | DK2, XT15, XT16 | statiolake/docker.devhub |
| PH1 | Sonnet | RV4 | statiolake/pahcer-ui (renamed from vscode-pahcer-ui) |
| PH2 | Sonnet | PH1, XT7, XT8, XT10, XT15, XS1, XS2 | statiolake/pahcer-ui |
| PH3 | Sonnet | PH2, XT13 | statiolake/pahcer-ui |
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
EXT (REST)   by their Needs, taken up after RV: XT13 XT14 (XT6), XT15 (LS2), XT16 (CW3), XS3 (CW2), XS4 LS14 (LS1)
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

#### X5 — Settings for servers and extensions (Sonnet)

- **Scope**: `[editor.language_servers.<name>]` (`command`, `languages`,
  `root_markers`, `settings`, `init_options`) and `[extensions."o/r"]`
  (`version`, `enabled`, `settings`, `secrets`) in `model/config.ts`, with
  diagnostics. Their rows in the settings window, as the file has them.
- **Files**: `model/config.ts`, `model/config.test.ts`, the settings window's files.
- **Tests**: valid tables; each error's diagnostic; round trip.
- **Depends**: none.

#### X6 — Floats (Sonnet)

- **Scope**: `page/Float.tsx`, VS Code's hover look (`editor-extensions.md`
  "Floats"): Markdown through the conversation renderer, code through
  `monaco.editor.colorize`, anchored at a window position, with focus,
  scroll, `y`, and close on `<Esc>`/`q`/edit/move. The keys go through
  the page's routing, as the panel's do.
- **Files**: `page/Float.tsx`, `page/float.ts` (pure keys), `page/editor.css`.
- **Tests**: the key model; Electron: placed at a cursor near each edge.
- **Depends**: none.

### Containers (after CW2)

| Id | Model | Scope | Files | Tests | Needs |
| --- | --- | --- | --- | --- | --- |
| CW3 | Sonnet | `DevHub: Attach Container…` and Detach on a Workspace: `docker ps` on its machine, those that mount its folder (others disabled with the reason), ref by Compose labels else name, the row's facts (`container api`), `workspace.attachContainer` for XT16 | `main/shell/containers.ts`, the row menu, `model/commands.ts` | a fake docker: listing, the mount filter, attach and detach persisted | CW2 |
| CW4 | Sonnet | `DevHub: Open Container Terminal` and the Editor's `:terminal`: a window in the Workspace's tmux session running `docker exec -it -u … -w … <id> <shell>` | `main/shell/containers.ts`, `core/ex/commands/terminal.ts` | the composed command for local and ssh; `:terminal` without a container is E | CW2 |
| CW5 | Sonnet | `:!` and filters in the toolchain, in the mapped folder with `%` mapped (E6's `main/editorHost/shell.ts` through `ToolchainRuntime`); the `:machine {cmd}` modifier (decision 1 of `container-workspaces.md`) | `main/editorHost/shell.ts`, `core/ex/commands/shell.ts`, `core/ex/parse.ts` (the modifier) | toolchain and machine runs over a fake docker; `%` mapped | CW2 |
| CW6 | Opus | Container files: `FileRef.on = "toolchain"` buffers read, written and polled through the toolchain runtime, `:e container:/…`, the marks (`[container]`, the breadcrumb, `:ls`'s `c`), hot exit keeping the `FileRef`; LSP answers outside every mount opening one | `main/editorHost/files.ts`, `page/files.ts`, `session/model.ts`, `page/hotExit.ts` | read, write, E949 and polling on a fake docker; a definition into `/usr/lib` opening a marked buffer | CW2, X4 |
| CW7 | Opus | Reopen in Container from `devcontainer.json`: labels, start if stopped, `devcontainer up` only on asking, the person's CLI resolved on the machine, the build log, `shutdownAction` for a container DevHub started (`startedId`), the worktree `.git` mounts (restore `runtime/worktreeMount.ts` from `e9f5c8d6^`, adapted) | `main/runtime/devcontainer.ts`, `main/runtime/worktreeMount.ts`, `main/runtime/buildLog.ts` | a fake `devcontainer` and docker: found, started, built after the question, the log written, shutdown rules, the worktree plan's table | CW3 |
| CW8 | Sonnet | `devhub toolchain -- <cmd>`: the Go CLI asks the app, which runs it through the Workspace's toolchain and streams stdout/stderr and the exit code back; refused outside a Workspace | `cli/*`, `main/cli/tell/*` | the CLI's tests; the app side over a fake toolchain | CW2 |

### LSP (after LS1)

| Id | Model | Scope | Files | Tests | Needs |
| --- | --- | --- | --- | --- | --- |
| LS1 | Opus | The LSP client in the host (`editor-extensions.md` "What the client does"): servers per (name, root) from settings and part manifests, resolved in their place; initialize with the capabilities phase 2 uses (`utf-16`, `snippetSupport: false`); sync; `PathMap` both ways; cancellation; server → client requests; crash restarts; logs; `:lsp info/restart/stop/log` | `src/extensionHost/lsp/*`, `core/ex/commands/lsp.ts` | a fake server over stdio: initialize, sync in order, a request cancelled, a crash and restart, paths mapped through a container map | X1, X4, X5 |
| LS2 | Sonnet | Diagnostics: markers in the theme's roles, `]d [d ]D [D` motions, `CTRL-W d` float, status counts, an extension's sources joined | `motions/diagnostic.ts`, `actions/diagnostic.ts`, `page/diagnostics.ts` | motions per cursor; counts; N-cursor case | LS1, XM |
| LS3 | Sonnet | `gd gD` deferred (S2's `motions/searchWord.ts`), `CTRL-]`, `CTRL-W ]`, `grt`, `gri` (several answers to a result list) | `motions/searchWord.ts`, `actions/definition.ts` | provider present and absent; a server error not falling back; another buffer; `dgd` searching text | LS1, X2 |
| LS4 | Sonnet | `K` hover in a float, `K` again focusing it | `actions/hover.ts` | through the fake port; no provider | LS1, X2, X6 |
| LS5 | Sonnet | `grr` to a result list; `gO` to P1's picker, VS Code's symbol look | `actions/references.ts`, `page/picker/symbols.ts` | list contents; picker rows | LS1, X2 |
| LS6 | Opus | The edit applier (`editor-extensions.md` "The edit applier"): loaded and unloaded files, versions, file operations, one undo step per buffer, `workspace/applyEdit` | `page/workspaceEdit.ts` | each case; a moved version refusing all | LS1 |
| LS7 | Sonnet | `grn`: prepareRename, the command input with the name, the applier | `actions/rename.ts` | through the fake port and applier | LS6, X2 |
| LS8 | Sonnet | `gra` in normal and visual mode: the quick pick, an edit or a server command | `actions/codeAction.ts` | through the fake port | LS6, X2 |
| LS9 | Sonnet | `=` (O2's `operators/shift.ts`) and `gq` (O4's `operators/format.ts`) with range formatting; `:lsp format`; `gw` unchanged (check `:help gw`) | `operators/{shift,format}.ts`, `core/ex/commands/lsp.ts` | with and without a provider; `.` of `=`; N targets in one batch | LS6, X2 |
| LS10 | Opus | Completion: XM's verdict (Monaco's widget or E7's menu), `InsertContext.menu`, insert `<C-x><C-o> <C-n> <C-p> <C-y> <C-e>`, `'autocomplete'`, trigger characters, the accepted text in the insert log, N cursors | `insert/completion.ts`, `page/completion.ts`, `core/options/ls10.ts` | `.` after an accepted item; `<C-y>`/`<C-e>` with the menu shown and hidden; N cursors; Electron: the menu in insert mode | LS1, XM |
| LS11 | Sonnet | Signature help: insert `<C-s>` and trigger characters, a float above the cursor | `insert/signature.ts`, `page/signature.ts` | through the fake port | LS1, X6 |
| LS12 | Sonnet | Semantic tokens: the full-document provider, `editorRoles`' semantic rules, off in large-file mode | `page/semanticTokens.ts`, `model/themes/monacoTheme.ts` | the legend mapped to roles; Electron: tokens drawn | LS1, XM |
| LS13 | Sonnet | `gc gcc` commenting (Neovim's), and O4's leader from `ctx.language` | `operators/comment.ts`, `operators/format.ts` | per language; no comment string; N cursors; `.` | X3 |

### Extensions: what the Review extension needs, first

The Review extension is the first extension carved out and the API's
proving ground (`editor-extensions.md`, "The Review extension"), so the
XT tasks it needs come first, and its RV tasks follow them directly. The
XT tasks only other extensions need come after RV.

| Id | Model | Scope | Files | Tests | Needs |
| --- | --- | --- | --- | --- | --- |
| XT1 | Opus | The API and the manifest: `@devhub/api`'s `devhub.d.ts` (every signature of `editor-extensions.md` "The API", including `agents`, `links`, `storage`, `ui.active`, `host.*`, the `Page` members), the manifest schema with parts by role, each part's `node` flags and `capabilities`, page placement (`editor`, `side` with its chord), servers per part, `hosts` grants in settings, its validation, `apiVersion` 1 | `packages/extension-api/*`, `src/ipc/extensionManifest.ts` | manifests valid and each refusal; the d.ts compiles in a sample extension | — |
| XT2 | Sonnet | Install: `gh release download`, sha256 lock (with the capabilities approved), unpack, delivery of each part to its place, the update check in the settings window, `bundled-binaries.md` and `bundledBinaries.test.ts` naming the exception; **bundled extensions** (a pinned release named in `extensions/bundled.json` by repository, tag and sha256: fetched and checked by DevHub's build, shipped in the app, delivered by digest, loaded without `gh` or the person's lock; `--review <dir>` takes a local build instead, for work across both repositories) | `main/extensions/{install,lock,bundled}.ts`, the settings window, `scripts/build-extensions.mjs` | a fake `gh`: install, a moved tag refused, delivery to a fake host; a bundled extension fetched, its digest checked (a wrong one refused), found and delivered | XT1, X5, XN |
| XT3 | Opus | Parts and **the broker**: one process per `machine`/`toolchain` part instance with its `node` flags, activation events, every `part/*` and `ext/*` through the broker in the UI host (no machine ↔ toolchain port), the caller known by its port, capability checks against the manifest, the lock and the per-host grants (`local` vs remote, containers remote), the approval question per version, `PermissionError` naming the grant, the call log per extension (`:ext log`, summarized arguments, redaction), `:ext info`, `deactivate` and kill, the hosts providing `@devhub/api` and `std` at run time; `process-model.md` | `src/extensionHost/parts/*`, `src/extensionHost/broker/*`, `main/extensions/approval.ts`, `docs/process-model.md` | a sample extension of three parts calling each other locally and over the fake ssh, every call seen by the broker; a host-sensitive call from a remote part refused and then granted per host; a forged caller on a host limited to that host's grants; a crash; the log has no secret or text body | X1, XT1, XT2, XS1 |
| XT4 | Opus | The UI part runner: a hidden renderer with `sandbox: true`, no Node, the port bridge only, CSP `connect-src 'none'` with `'wasm-unsafe-eval'`; one Worker per `ui` part with its port to the broker; a Worker terminated alone, the runner restarted under the restart rule; `std` provided to Workers | `main/extensions/uiRunner.ts`, `src/extensionUiRunner/*` | Electron: a `ui` part answering a call; `fetch` and `require` failing in it; a hung Worker terminated; a `.wasm` module loaded | XT3 |
| XT5 | Sonnet | Commands: one `defineEx` per extension from its manifest (`Registry.with`), subcommand completion, the command with no subcommand, palette entries | `page/extensionCommands.ts`, `model/commands.ts` | `:Name sub args`; `:Name` alone; completion; a part not activated yet being activated | XT3 |
| XT6 | Opus | The page renderer and its placements: the pure key model, the tree diff, a `list` drawn; `editor` placement (`kind: "page"` in the session and its persistence, `:ext open`, routing before the engine, FT1's way) and `side` placement (a right-area tab of `model/sideArea.ts` from the manifest, its title, badge and `Cmd+Q` chord checked free, the keys of a page with no Editor around it); `onDidShow`/`onDidHide`, `reveal` | `session/*`, `page/extensionPage/{model,Page}.ts*`, `page/main.tsx`, `model/sideArea.ts`, `shell/side/*`, `main/shell/chords.ts` | keys on the model; persistence; Electron: a page in a split, `CTRL-W` out and back; a side tab by its chord, its badge | XT3 |
| XT7 | Sonnet | `list` with sections and sticky headings, `toolbar`, `empty`, row `actions` and `menu` (the quick pick), `g?` | `page/extensionPage/{List,Toolbar}.tsx` | keys and rendering | XT6 |
| XT8 | Sonnet | `form` fields (insert-like entry and `<Esc>`), `table`, `markdown`, `text`, `badge`, `progress`, `kbd`, `split` | `page/extensionPage/{Form,Table,Split,…}.tsx` | field entry and leave; table sort | XT6 |
| XT9 | Opus | `codeView` and `diffView` (`editor-extensions.md` "Code in a page"): declared as data, rendered by DevHub with the Editor's Monaco bundle (`monaco/load.ts`), theme and fonts in both placements (the side area's renderer loads the Editor's bundle; no iframe, no extension Monaco); `codeView` one read-only model; `diffView` inline as a synthesized model of merged lines with both numbers, the diff grounds as decorations, a mark column, threads and a composer as view zones in the UI font; `diffView` side by side over Monaco's diff editor; mouse selection copying without numbers | `page/extensionPage/{CodeView,DiffView}.tsx`, `page/extensionPage/diffModel.ts`, `monaco/load.ts`, `shell/side/*` (loading the bundle) | the merged model's lines and numbers; Electron: both views drawn in the theme in an Editor page and a side tab, a thread and a composer placed, copy without numbers | XT6 |
| XV1 | Opus | The engine's read-only view mode: `BufferEntry.kind: "view"`, the registry subset it keeps (motions and counts, `/ ? n N * #`, `gg G`, scrolling, visual and `y`, marks and the jump list), changing commands unbound and their keys E21 unless a page action takes them, page actions layered by `Registry.with` with the free-key check and declared overrides (`g?` lists them), the cursor and visual range handed to an action in the view's lines (a `diffView`'s with both numbers and side), `CTRL-W h/l` between side-by-side models | `core/view/*`, `page/extensionPage/viewKeys.ts`, `core/testing/*` (a view harness) | each kept command in a view; a changing key's E21; an action on a free key and an override; a visual range handed over; N cursors absent (one cursor in a view) | XT9 |
| XT10 | Sonnet | UI services and UI state: `notify`, `ask`, `input`, `pick`, `clipboard.write`/`read`, `browser.open` (http and https), `terminal.run` (machine or toolchain), `ui.active`/`onDidChangeActive` (mapped into the part's place), `ui.theme`, `workspaces.list/get` | `page/extensionUi.ts`, `main/extensions/services.ts` | each through a fake part, a `toolchain` part's paths mapped; capabilities refused | XT3 |
| XT11 | Sonnet | Secrets, settings and storage for parts: slots mapped in settings, the value main → the broker → the part's host, `secrets.set`, per-host `secrets` grants; `ctx.storage` and `workspace.storage` (per folder and machine) kept by main; `devhub --tell extensions list\|forget\|update` | `main/extensions/{secrets,storage}.ts`, `cli/*`, `main/cli/tell/*` | a value never on a page wire or in a log; an unmapped slot's message; storage round trip per Workspace | XT3 |
| XT12 | Sonnet | Agents, links and the Editor's open: `agents.beside`, `agents.send` (`queueInjection`, confirmed, refused with no Agent beside), `links.handleFile` (one holder, before the Editor), `editor.open(…, { at, reveal })` showing the エディタ tab beside the same Agent | `main/extensions/agents.ts`, `main/shell/externalLinks.ts`, `page/extensionEditor.ts` | a send queued and refused; a link taken and passed on; open with reveal | XT3 |

### Standard library

| Id | Model | Scope | Files | Tests | Needs |
| --- | --- | --- | --- | --- | --- |
| XS1 | Opus | `@devhub/api`'s `std` layout, versioned with the API; `std/exec` (the Runtime's semantics in the part's place: login environment, `resolveProgram`'s search and "unavailable", argv only, line streams, cancellation, non-zero exit as an error; over `host.exec` in a `ui` part), `std/watch` (`fs.watch` else the cadence poll, settled, `HEAD` and refs), `std/log` | `packages/extension-api/std/{exec,watch,log}/*` | on Node locally and over the fake ssh: a missing program's sentence, cancellation, a settled burst, a poll where watch gives nothing | XT1 |
| XS2 | Sonnet | `std/pages`: `list` and `tree` models (sections, grouping, single-child folders as one row, selection kept across renders), `table` (columns, sort), `form` (fields, validation, dirty state), producing XT1's component trees | `packages/extension-api/std/pages/*` | pure tests: folding, selection kept, sort, validation | XT1 |
| XS3 | Sonnet | `std/docker`: `ps`, `inspect`, `logs -f`, start/stop/rm, `compose` by project and service, over `std/exec`, parsing `--format json` in the pure module CW2's `main/runtime/container.ts` also imports | `packages/extension-api/std/docker/*`, `main/runtime/container.ts` (the import) | against a `docker` that is a script: each call and parse; a missing daemon's sentence | XS1, CW2 |
| XS4 | Sonnet | `std/lsp`: typed requests and notifications to a part's declared servers, `workspace/executeCommand`, a status tracker, position conversions | `packages/extension-api/std/lsp/*` | against a fake server | XS1, LS1 |

### Review (after the XT tasks above)

In `statiolake/review-relay` (`editor-extensions.md`, decision 11): RR1
in its core, RV1–RV3 in its `devhub/`, from the DevHub tag that has the
API they need; RV4 in this repository, pinning the release and removing
the in-tree tab. Files of RR1–RV3 are that repository's paths.

| Id | Model | Scope | Files | Tests | Needs |
| --- | --- | --- | --- | --- | --- |
| RR1 | Opus | The core, in `statiolake/review-relay`: vscode-review-relay's comments-only core merged back in (its `attach` boundary, `session`, `host`); the stdio boundary carrying what `devhub/` needs: a scope as diff arguments (`--branch`, `HEAD`, `X`, `--merge-base X`; the right side the work tree, `X..Y` refused), the changed files with statuses, renames' old paths and untracked files, a file's view (every line, both numbers; an unchanged file as it is), marks per diff (set, clear, clear all, a mark kept for a file that leaves the diff, viewed again when the content comes back), the changed-since view and the lines changed since (`•`), and an import of a mark with its snapshot blob (for RV4); the core prebuilt for darwin and linux, amd64 and arm64; the release workflow building `devhub-extension.tgz` beside the VSIX from the one tag | the core (`internal/*`, `cmd/`), `.github/workflows/*` | `reviewHost.test.ts`'s and `model/review.test.ts`'s cases ported to Go (cases, not code) on a real git repository; the boundary's requests; a reproducible build of `bin/` | XT1 |
| RV1 | Opus | The `machine` part: the core of the machine's platform run from the extension's directory over its boundary, the scope's files, views and marks from it, following the folder and `HEAD` with `std/watch` while the page is shown, asking the core again; state in `workspace.storage` | `devhub/{manifest.json,src/machine/*}` | through `@devhub/api`'s test host at the pinned DevHub tag, on a real git repository, locally and over the fake ssh; the purity test (`@devhub/api` only) | RR1, XT2, XT3, XT11, XS1 |
| RV2 | Opus | The `ui` part: the page in the `side` placement (title, chord `R`, the badge of files still to view), toolbar (scope, revision with recent ones, counts, the base the core chose), the file list as tree or paths (`std/pages`), the file through `diffView` inline (the base or snapshot against the work tree, `•` marks, `s`; `codeView` for an unchanged file), comments pending and single on the line or a visual range, questions, submit, sending with `agents.send`; the keys of `review.md` "Keys" in the list, and in the file the map of `editor-extensions.md`'s decision 12 over read-only Vim | `devhub/src/ui/*` | `reviewTab.test.tsx`'s cases ported; Electron (DevHub's, at the pinned tag): the tab by `Cmd+Q Cmd+R`, a comment sent to a fake Agent | RV1, XT4, XT6, XT7, XT8, XT9, XV1, XT10, XT12, XS2 |
| RV3 | Sonnet | Two-way navigation: `e`, and `<CR>`/`o` on a hunk or file row, open the Editor at the line beside the same Agent; `:Review` and `Cmd+Q Cmd+R` in the Editor open the review of the current file at the cursor's line; positions kept both ways; file links beside the Workspace's Agents into the review (`links.handleFile`); then a release of `statiolake/review-relay` | `devhub/src/ui/navigate.ts`, `devhub/manifest.json` | each direction through fakes; positions kept; Electron: Editor → review → Editor at the same lines | RV2, XT5, XT12 |
| RV4 | Opus | The switch, in DevHub: pin that release in `extensions/bundled.json` (tag, sha256) and test it in DevHub's suite (an Electron test of the bundled extension: the tab, a comment sent); remove the in-tree tab (`shell/side/ReviewTab.tsx`, `main/review/*`, what is left of `model/review.ts`, the side IPC and preload pieces, `SideTab`'s `"review"`); convert `<userData>/review.json` into the extension's Workspace storage once and delete it, its marks and the snapshots under `refs/devhub-review/<id>` handed to the core's import (then `git update-ref -d`); move `review_comment`, `review_submitted`, `review_question` from `[orchestrator.texts]` to the extension's settings with a diagnostic for the old keys; rewrite `review.md` for the extension | the files named, `extensions/bundled.json`, `model/config.ts`, `model/injectedTexts.ts`, `main/orchestrator/workerMessages.ts`, `docs/review.md`, `docs/settings.md` | the conversion of a `review.json` and its marks; the old keys' diagnostic; no reference to the removed files left | RV3 |

### Extensions: the rest (after RV)

| Id | Model | Scope | Files | Tests | Needs |
| --- | --- | --- | --- | --- | --- |
| XT13 | Sonnet | `chart` (line and scatter, axes, legend) by the dataviz rules and DevHub's palette | `page/extensionPage/Chart.tsx` | rendering from series | XT6 |
| XT14 | Opus | Web frames: `devhub-frame:` in main asking the page, the page asking the serving part over the mesh, the sandbox and CSP, the frame script (theme variables, `post`/`onMessage`, `<C-w>` and `<Esc><Esc>` back) | `main/shell/framesProtocol.ts`, `page/extensionPage/Frame.tsx`, `src/extensionHost/frames.ts` | Electron: a frame from a part's directory on a fake host, keys out of it, no network | XT6 |
| XT15 | Opus | The rest of the Editor API: `documents`, `read`, `edit` (versions, one undo step, E21), `onDidChange`, `decorations` (roles), `diagnostics` (joined with LS2's), `listBuffer` with `append`/`follow`, files named in the part's place | `page/extensionEditor.ts`, `session/*` (list append) | each method through a fake part; a version refused; follow | XT3, LS2 |
| XT16 | Sonnet | `workspaces.attach`: `attachContainer` (CW3) through the broker, granted at approval to a local part (the Docker extension's `ui` part), by a per-host grant to a remote one | `main/extensions/services.ts` | attach through a fake part; a remote part refused without the grant | XT10, CW3 |
| LS14 | Opus | A `ui` part's server: the LSP client in the UI host on this Mac, started by DevHub from the manifest (approval as `host.exec`), `doc/*` from every Editor page over its port, URIs the machine's paths with no `PathMap`, merged by X4 | `src/extensionHost/lsp/*`, `page/hosts.ts` | a fake server in the UI host fed by two Editor pages; an SSH Workspace's paths passed unchanged | LS1, XT3 |

### Copilot

| Id | Model | Scope | Files | Tests | Needs | Repo |
| --- | --- | --- | --- | --- | --- | --- |
| CP1 | Opus | Ghost text in DevHub: `InsertContext.inline` over `inlineCompletion` providers, Monaco's inline completions driven by commands, one cursor only, the debounce, `<Tab> <D-Right> <M-]> <M-[> <D-]> <D-[> <C-]>`, `didShow`/`didPartiallyAccept`/accept command hooks for the provider, cancel on move and mode, `.` logging the text | `insert/inline.ts`, `page/inline.ts`, `monaco/load.ts` | `.` after accepting; partial accept length; cancel; Electron: ghost text drawn in the theme | LS1, XM | |
| CP2 | Sonnet | The extension (`editor-extensions.md` "Copilot"): one `ui` part declaring the server (the pinned npm `dist/` vendored under `server/`, run on Electron as Node by LS14; the master's decision 2), initialize options, `didChangeConfiguration`, `didFocus`, status, sign-in and out on its page, `showMessageRequest`, `:Copilot`; check and record in `editor-extensions.md` whether the server reads `workspaceFolders` and that an absent folder (an SSH Workspace's) costs no error | the new repository | a fake server answering the README's messages; the real server with a folder absent on the Mac | CP1, LS14, XT7, XT11, XS4 | statiolake/copilot.devhub (new) |

### Re-made extensions (after Review)

Docker is one repository of its own, its logic written again on the
standard library with `statiolake/vscode-docker-container` read as a
reference only. Pahcer shares its logic core: `statiolake/pahcer-ui`, renamed
from `statiolake/vscode-pahcer-ui`, holds `core/`, `vscode/` and `devhub/`.

| Id | Model | Scope | Needs | Repo |
| --- | --- | --- | --- | --- |
| DK1 | Sonnet | The new repository: `@devhub/api` at a DevHub tag, the bundle with `@devhub/api` external, the release workflow building `devhub-extension.tgz`; a `machine` part listing and acting on the machine's Docker through `std/docker` (reimplementing what `vscode-docker-container`'s `dockerCli.ts`, `busy.ts`, `resources.ts`, `refreshScheduler.ts` and `tree.ts` do, read as a reference) | RV4, XS3 | statiolake/docker.devhub (new) |
| DK2 | Sonnet | A `ui` part drawing the page of `editor-extensions.md` "Docker Containers" with `std/pages` (sections, rows, actions, menus, asks) | DK1, XT7, XT10, XS2 | statiolake/docker.devhub |
| DK3 | Sonnet | Logs (`listBuffer` with follow), Execute Bash (`terminal.run`), Use as This Workspace's Container (`attachContainer`), copy name; a README in `docker-container.devhub` pointing here, for the master to archive it | DK2, XT15, XT16 | statiolake/docker.devhub |
| PH1 | Sonnet | The master (or this task, given the rights) renames `statiolake/vscode-pahcer-ui` to `statiolake/pahcer-ui`. Then a pnpm workspace: ports for `pahcerAdapter.ts` (`TaskRunner`) and `gitAdapter.ts` (`UiPort`, `DiffPort`), `core/` without `vscode`, `vscode/` the VS Code extension through them, working, its tests unchanged, the VSIX released as before | RV4 | statiolake/pahcer-ui |
| PH2 | Sonnet | `devhub/` on the standard library: the ports implemented with `std/exec` and `std/watch`, a `toolchain` part (`pahcer run` through `terminal.run`, results), a `ui` part with the page (init, run options form, results list by execution or seed, sort, comments, open files, diff as a `listBuffer`) with `std/pages`, the release workflow building `devhub-extension.tgz` beside the VSIX from one tag | PH1, XT7, XT8, XT10, XT15, XS1, XS2 | statiolake/pahcer-ui |
| PH3 | Sonnet | The comparison as a `chart` in a `split`, from the core's aggregator and expressions | PH2, XT13 | statiolake/pahcer-ui |
| PH4 | Sonnet | The visualizer as a `frame`: `frame.serve(".pahcer-ui/visualizer")`, seed and files by `frame.post` | PH2, XT14 | statiolake/pahcer-ui |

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
