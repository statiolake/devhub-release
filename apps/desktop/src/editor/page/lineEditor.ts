/**
 * The command line (`docs/keybindings.md` "The command line"): one line of
 * the Editor's own component, Monaco and the Vim engine, wherever a
 * command is typed by name, the Editor's `:` and DevHub's `<D-q>:` alike.
 *
 * - **It is a buffer**, as Vim's command-line window is: the lines run
 *   before (oldest first) and the line being typed, the cursor at its end,
 *   in insert mode. The engine and the person's bindings are the Editor's
 *   (`builtinRegistry`, `personKeymap`): `<Up>` is the line before, `<Esc>`
 *   is normal mode, `k` and `/` find an earlier line, `<C-r>` puts a
 *   register. A paste is one line, by the clipboard's event or by any key
 *   bound to the act (`linePaste.ts`: the line's own paste entries).
 * - **`<CR>` runs the cursor's line as it reads**, in any mode. In a line
 *   with a list, an item selected in the menu is taken first (it is in
 *   the line already: the menu closes) and the next `<CR>` runs. `:w<CR>`
 *   writes while the menu offers `wall`: nothing is selected, so nothing
 *   is in the line.
 *   `<C-c>`, and `<Esc>` in normal mode with nothing pending, close it
 *   without running. These keys, and `<Tab>` below, are the line's own, as
 *   a list's Return is a widget's (`docs/keybindings.md` "What is not in
 *   the table").
 * - **Completion** is the Editor's: Monaco's suggest widget (`windowMenu`)
 *   over the line's language features (`lineFeatures`), which answer from
 *   what the line's table and its sets offer at the caret (`complete`).
 *   `<C-x><C-o>` opens it (`<C-n>` too in a line with no list; with one,
 *   it is the list's next row while no menu shows), and typing does when
 *   `editor.completion.auto` is on, with nothing selected
 *   (`editor.completion.preselect` is a buffer's). `<Tab>` opens it in insert
 *   mode with its first item selected; while it shows, `<Tab>` takes the
 *   selected item (the first when none is selected) and closes it, as
 *   `<Tab>` does in a buffer (`insert:acceptCompletion`). It never goes
 *   through the items: `<C-n>` `<C-p>` and the cursor keys do.
 * - **The selected item is in the line**, as Neovim's wildmenu inserts the
 *   match `<Tab>` `<C-n>` `<C-p>` go to (`:help c_<Tab>`): each time the
 *   selection moves, the item's text takes the place of what was typed (or
 *   of the item before), and the menu keeps the items it offered for what
 *   was typed. `<C-e>` puts back what was typed and closes the menu
 *   (`:help 'wildmenu'`); any other key goes on from the line as it reads.
 */

import { hostPlatform } from "../../model/keyNotation";
import { lineEnd } from "../core/buffer";
import { createEngine } from "../core/createEngine";
import type { BoundCommands, SharedServices } from "../core/services";
import type { Engine } from "../core/engine";
import {
  acceptCompletion,
  completeNext,
  completePrevious,
  omniComplete,
} from "../core/insert/completion";
import type { KeyedEntry } from "../core/keymapTables";
import { primaryOf, oneCaret, type Key } from "../core/types";
import { listenInput } from "../monaco/input";
import {
  monaco,
  suggestInternals,
  type SuggestInternals,
} from "../monaco/load";
import { editorOptions, fontOptions } from "../monaco/options";
import {
  subscribeEditorTheme,
  THEME_NAME,
  wornEditorTheme,
} from "../monaco/theme";
import { MonacoBuffer, outsideBufferId } from "../monaco/buffer";
import { MonacoView } from "../monaco/view";
import { registerCompletion, windowMenu } from "./completion";
import { lineFeatures, type LineCompleter } from "./lineFeatures";
import { lineDrawn } from "./lineLayer";
import { lineRegistry } from "./linePaste";
import { personKeymap, placeCommandOfKey } from "./personKeymap";
import { ServerFailures } from "./serverFailures";
import { noCompletions } from "../../model/commandLine";

/** The language of a command line's model: only the line's provider answers it. */
export const LINE_LANGUAGE = "devhub-command-line";

/** The class of a command line's element: the page's listeners let its events through. */
export const LINE_EDITOR = "devhub-line-editor";

/** The command line made in an element (for its probe). */
const made = new WeakMap<Element, LineEditor>();

export function lineEditorIn(root: Element): LineEditor | undefined {
  return made.get(root);
}

let registered = false;

export interface LineEditorOptions {
  /** Where the line's Monaco is made. */
  readonly root: HTMLElement;
  /** The lines run before, oldest first. */
  readonly history: readonly string[];
  /** What the line starts with (`'<,'>`, a line that failed). */
  readonly start: string;
  readonly complete: LineCompleter;
  /** The cursor's line was run (`<CR>`). */
  readonly submit: (text: string) => void;
  /** It was closed without running. */
  readonly cancel: () => void;
  /** The line's text changed (a preview: `:s`'s matches). */
  readonly edited?: (text: string) => void;
  /** A completion's failure, said. */
  readonly say: (text: string) => void;
  /** DevHub's commands for its bindings, run where it was opened. */
  readonly commands: BoundCommands;
  /** The registers and settings of the Editor it is opened in; default: its own. */
  readonly shared?: SharedServices;
  readonly optionIsMeta: () => boolean;
  /**
   * The rows under the line (the `:` line's history, `CommandLine.tsx`):
   * while the completion menu is closed, the one picker's keys (`picker` in
   * the binding table) move in them (up with none chosen puts the line typed
   * before in the field), run the selected row (`<CR>`) and put it in the
   * line (`<Tab>`). With it the lines run before are these rows, not lines of the
   * buffer above the one typed.
   */
  readonly list?: LineList;
}

export interface LineList {
  /** The row chosen `by` rows on (`movedTo`); or, returned, the line to put in the field (one typed before). */
  move(by: number): string | undefined;
  /** Rows a page is. */
  page(): number;
  /** The selected row's line; none selected: undefined. */
  selected(): string | undefined;
  clear(): void;
}

/** What was typed, from the column it starts at. */
interface TypedPart {
  readonly column: number;
  readonly text: string;
}

export class LineEditor {
  readonly #editor: monaco.editor.IStandaloneCodeEditor;
  readonly #model: monaco.editor.ITextModel;
  readonly #engine: Engine;
  readonly #menu: ReturnType<typeof windowMenu>;
  /** A paste's text, until its `<Paste>` is handled (`lineRegistry` takes it). */
  #pasted: string | undefined;
  readonly #disposables: { dispose(): void }[] = [];
  #closed = false;
  #text: string;
  readonly #suggest: SuggestInternals;
  /** `<Tab>` is opening the menu: with its first item selected, as Vim's wildmenu completes. */
  #tabOpens = false;
  /** A key is being handled: the engine takes Monaco's cursors after it. */
  #inKey = false;
  /** What was typed where the selected item now is: `<C-e>` puts it back. */
  #typed: TypedPart | undefined;
  /** What `#typed` was when the key being handled came: kept by a key that moves the selection, put back by one that cancels the menu. */
  #typedBefore: TypedPart | undefined;

  constructor(private readonly options: LineEditorOptions) {
    if (!registered) {
      monaco.languages.register({ id: LINE_LANGUAGE });
      registered = true;
    }
    // The line is made at once, whatever has come yet: keys typed straight
    // after the key that opened it are its own. The Editor's look comes
    // with its theme, worn now or when it is (`wearTheme`).
    const theme = wornEditorTheme();
    const value = [
      ...(options.list === undefined ? options.history : []),
      options.start,
    ].join("\n");
    this.#model = monaco.editor.createModel(value, LINE_LANGUAGE);
    this.#text = options.start;
    const usual = editorOptions(this.#model);
    this.#editor = monaco.editor.create(options.root, {
      ...usual,
      model: this.#model,
      ...(theme === undefined ? {} : { theme: THEME_NAME }),
      lineNumbers: "off",
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: 0,
      renderLineHighlight: "none",
      scrollBeyondLastLine: false,
      wordWrap: "off",
      scrollbar: { vertical: "hidden", horizontal: "hidden" },
      overviewRulerLanes: 0,
      automaticLayout: true,
      fixedOverflowWidgets: true,
      // The Editor's font, wherever the line is: one fact (`wearEditorTheme`).
      ...(theme === undefined ? {} : fontOptions(theme.font)),
    });
    this.#fitHeight();
    const buffer = new MonacoBuffer(outsideBufferId(), this.#model);
    const view = new MonacoView(this.#editor);
    this.#menu = windowMenu(
      this.#editor,
      options.root,
      () => {
        this.#asked(acceptCompletion);
      },
      // A line's items bring no other edits.
      (_model, { since }) => {
        since.dispose();
      },
    );
    this.#suggest = suggestInternals(this.#editor);
    const features = lineFeatures(
      (lineNumber) => this.#model.getLineContent(lineNumber),
      options.complete,
    );
    const end = lineEnd(this.#model, this.#model.getLineCount());
    const registry = lineRegistry(hostPlatform(), () => {
      const text = this.#pasted;
      this.#pasted = undefined;
      return text;
    });
    const { engine } = createEngine({
      buffer,
      view,
      registry,
      keymap: personKeymap(registry),
      commands: options.commands,
      mode: "insert",
      cursors: oneCaret(end),
      ...(options.shared === undefined ? {} : { shared: options.shared }),
      language: {
        features,
        menu: {
          ...this.#menu,
          // Only `<Tab>` opens it with an item selected: one selected is
          // in the line, and typing never puts one there.
          open: (how) => {
            this.#menu.open({ ...how, preselect: this.#tabOpens });
          },
          move: (by) => {
            this.#typed ??= this.#typedBefore;
            this.#menu.move(by);
          },
          // Closed by a key of insert mode; a menu that goes with the mode
          // leaves the line as it reads.
          cancel: () => {
            const typed = this.#typedBefore;
            if (typed !== undefined && engine.mode === "insert")
              this.#putBack(typed);
            this.#menu.cancel();
          },
        },
      },
    });
    this.#engine = engine;
    this.#disposables.push(
      this.#suggest.onFocus(() => {
        this.#putSelected();
      }),
      this.#menu,
      registerCompletion({
        features: (model) => (model === this.#model ? features : undefined),
        failures: new ServerFailures(options.say),
        language: LINE_LANGUAGE,
      }),
      listenInput({
        root: options.root,
        target: {
          get typesText() {
            return engine.typesText;
          },
          handleKey: (key) => {
            this.key(key);
          },
          handleCommit: (text) => {
            engine.handleCommit(text);
            this.#changed();
          },
        },
        insert: view.insert,
        onPasteText: (text) => {
          this.#pasted = text;
        },
        optionIsMeta: options.optionIsMeta,
        clipboardText: () => "",
      }),
    );
    // The theme worn later (it came after the line opened, or changed):
    // the Editor's font, and the line as high as one of its lines.
    const unsubscribe = subscribeEditorTheme(() => {
      const worn = wornEditorTheme();
      if (worn === undefined) return;
      this.#editor.updateOptions(fontOptions(worn.font));
      this.#fitHeight();
    });
    this.#disposables.push({
      dispose: () => {
        unsubscribe();
      },
    });
    options.root.classList.add(LINE_EDITOR);
    made.set(options.root, this);
  }

  /**
   * One line shows, whole: the root is one line of the editor high, so the
   * lines run before (above it, as history) never show a sliver.
   */
  #fitHeight(): void {
    this.options.root.style.height = `${String(this.#editor.getOption(monaco.editor.EditorOption.lineHeight))}px`;
  }

  /** The cursor's line, as it would be run. */
  get text(): string {
    return this.#text;
  }

  get mode(): string {
    return this.#engine.mode;
  }

  /** The caret's column in the cursor's line (0-based). */
  get caret(): number {
    return this.#head().column - 1;
  }

  /** Whether its keys are its own: the focus is in its element. */
  get focused(): boolean {
    return this.#editor.hasTextFocus();
  }

  /** One key: the line's own three, or the engine's. */
  key(key: Key): void {
    this.#inOne(() => {
      this.#key(key);
    });
  }

  #inOne(does: () => void): void {
    if (this.#closed) return;
    this.#inKey = true;
    try {
      does();
    } finally {
      this.#inKey = false;
    }
  }

  /** `entry` done in the line, asked for by no key of the engine's (a press on a row). */
  #asked(entry: KeyedEntry): void {
    this.#inOne(() => {
      this.#typed = undefined;
      this.#engine.act(entry);
      this.#changed();
    });
  }

  #key(key: Key): void {
    const engine = this.#engine;
    const idle = !engine.inCommand;
    const list = this.options.list;
    if (list !== undefined && idle && engine.mode === "insert") {
      if (this.#menu.visible()) {
        // The menu has the keys that move and choose: a chosen candidate
        // goes into the line and nothing runs.
        if (key === "<Down>" || key === "<Up>") {
          engine.act(key === "<Down>" ? completeNext : completePrevious);
          this.#changed();
          return;
        }
        if (key === "<CR>" && this.#typed !== undefined) {
          this.#typed = undefined;
          this.#menu.cancel();
          this.#changed();
          return;
        }
      } else {
        // The one picker's keys: they move in the rows, run one or put it
        // in the line.
        const does = placeCommandOfKey("picker", key);
        const by =
          does === "down"
            ? 1
            : does === "up"
              ? -1
              : does === "pageDown"
                ? list.page()
                : does === "pageUp"
                  ? -list.page()
                  : undefined;
        if (by !== undefined) {
          const line = list.move(by);
          if (line !== undefined) this.#replaceLine(line);
          return;
        }
        const row = list.selected();
        if (row !== undefined && does === "choose") {
          this.#close();
          this.options.submit(row);
          return;
        }
        if (row !== undefined && does === "complete") {
          list.clear();
          this.#replaceLine(row);
          return;
        }
        // Any other key goes on from the line as typed.
        if (row !== undefined) list.clear();
      }
    }
    if (key === "<CR>" && idle) {
      this.#close();
      this.options.submit(this.#cursorLine());
      return;
    }
    // A key goes on from the line as it reads, unless what it does is move
    // the selection in the menu or cancel it (the menu's `move`, `cancel`).
    const typed = this.#typed;
    this.#typed = undefined;
    // `<Tab>` completes in insert mode, as in Vim's command-line window.
    if (engine.mode === "insert" && key === "<Tab>") {
      if (this.#menu.visible()) {
        // `<Tab>` takes the selected candidate, or the first when none is
        // selected yet, and the menu closes: it never goes through the
        // candidates (`<C-n>` `<C-p>` and the cursor keys do).
        if (typed === undefined) {
          engine.act(completeNext);
          if (this.#typed === undefined) this.#putSelected();
        }
        this.#typed = undefined;
        this.#menu.cancel();
        this.#changed();
        return;
      }
      this.#tabOpens = true;
      try {
        engine.act(omniComplete);
      } finally {
        this.#tabOpens = false;
      }
      this.#changed();
      return;
    }
    if (
      key === "<C-c>" ||
      (key === "<Esc>" && idle && engine.mode === "normal")
    ) {
      this.#close();
      this.options.cancel();
      return;
    }
    this.#typedBefore = typed;
    try {
      engine.handleKey(key);
    } finally {
      this.#typedBefore = undefined;
      // The paste's text is its `<Paste>`'s alone: taken by the paste
      // entry, or left by a key that ran something else.
      this.#pasted = undefined;
    }
    // A line inside the line (`:` `/` in its normal mode) is not drawn: it
    // is left, as nothing could be typed into it.
    if (engine.awaitedLine !== undefined) engine.cancelLine();
    this.#changed();
  }

  focus(): void {
    this.#editor.focus();
  }

  dispose(): void {
    this.#closed = true;
    made.delete(this.options.root);
    for (const one of this.#disposables.splice(0)) one.dispose();
    this.#editor.dispose();
    this.#model.dispose();
  }

  /** The primary cursor, as the engine has it (Monaco's is drawn later). */
  #head() {
    const set = this.#engine.cursors;
    return primaryOf(set).head;
  }

  #cursorLine(): string {
    return this.#model.getLineContent(this.#head().lineNumber);
  }

  /**
   * The selected item into the line (the selection moved, or the items
   * showed with the first selected): in place of what was typed, which is
   * kept for `<C-e>`. A move made by no key (the first item showing after
   * `<Tab>`, a press on a row) gives the engine Monaco's cursor.
   */
  #putSelected(): void {
    if (this.#closed) return;
    // Selected once: the items shown again as typing goes on have none.
    this.#suggest.preselect(false);
    const engine = this.#engine;
    if (!this.#inKey && engine.pending) {
      // A key sequence is under way (`<C-r>`): the line is not changed
      // under it, and nothing is selected that is not in the line.
      this.#menu.cancel();
      return;
    }
    const before = this.#editor.getPosition();
    const replaced = this.#suggest.put();
    if (replaced === undefined || before === null) return;
    this.#typed ??= {
      column: before.column - replaced.length,
      text: replaced,
    };
    if (!this.#inKey) this.#syncCursor();
    this.#changed();
  }

  /** What was typed back where the selected item is (`<C-e>`). */
  #putBack(typed: TypedPart): void {
    const at = this.#editor.getPosition();
    if (!at) return;
    this.#editor.executeEdits("devhub.putBack", [
      {
        range: new monaco.Range(
          at.lineNumber,
          typed.column,
          at.lineNumber,
          at.column,
        ),
        text: typed.text,
      },
    ]);
    this.#editor.setPosition({
      lineNumber: at.lineNumber,
      column: typed.column + typed.text.length,
    });
  }

  /** The cursor's line becomes `text`, the cursor at its end (a history row put in the line). */
  #replaceLine(text: string): void {
    const at = this.#head().lineNumber;
    this.#editor.executeEdits("devhub.historyRow", [
      {
        range: new monaco.Range(at, 1, at, this.#model.getLineMaxColumn(at)),
        text,
      },
    ]);
    this.#editor.setPosition({ lineNumber: at, column: text.length + 1 });
    this.#syncCursor();
    this.#changed();
  }

  /** The engine's cursor where Monaco's is, after a change made by no key. */
  #syncCursor(): void {
    const at = this.#editor.getPosition();
    if (!at) return;
    const place = { lineNumber: at.lineNumber, column: at.column };
    this.#engine.handleViewCursors(oneCaret(place));
  }

  #changed(): void {
    const text = this.#cursorLine();
    if (text === this.#text) return;
    this.#text = text;
    this.options.edited?.(text);
  }

  #close(): void {
    this.#closed = true;
  }
}

/**
 * Make one line out of sight, without the keys, type a key in it and drop
 * it: the first Monaco editor of a document and the line's own first run
 * (its engine, its listeners, a key typed) cost some 120 ms once, which
 * every later line does not pay. Done as the document can first open a
 * line (`DocumentCommandLine`, before it says how), and before any Editor
 * is drawn: every line opened, the first `:` or `<D-q>:` too, comes after
 * it, whenever the person types, so it is drawn as soon as every later
 * one. Monaco's first editor is then made before an Editor's, a code
 * view's or a picker's preview too. Never beside a real line: one drawn
 * first skips it.
 */
export function prepareLine(doc: Document): void {
  // A line opened first was made already: none beside it, which could
  // take its keys or its focus.
  if (lineDrawn(doc)) return;
  const root = doc.createElement("div");
  root.style.cssText =
    "position: fixed; top: 0; left: -10000px; width: 400px; visibility: hidden";
  doc.body.append(root);
  try {
    const line = new LineEditor({
      root,
      history: [],
      start: "",
      complete: (_text, caret) => noCompletions(caret),
      submit: () => undefined,
      cancel: () => undefined,
      say: () => undefined,
      commands: {
        run: () => {
          throw new Error("a line made ahead runs nothing");
        },
      },
      optionIsMeta: () => false,
    });
    // A key through it, as the first typed after `:` goes: its engine's
    // and Monaco's paths for an edit run once here.
    line.key("x");
    line.dispose();
  } finally {
    root.remove();
  }
}
