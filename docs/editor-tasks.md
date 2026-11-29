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
  Editor page, closed with it): `read` (stat, `readTextFile` of 16 MiB + 1,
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
