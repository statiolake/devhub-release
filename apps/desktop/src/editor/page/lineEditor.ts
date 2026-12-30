/**
 * The command line (`docs/keybindings.md` "The command line"): one line of the
 * Editor's own component, Monaco and the Vim engine, wherever a command is
 * typed by name, the Editor's `:` and DevHub's `open_command_line` alike.
 *
 * In a line with no list `<C-n>` opens the completion menu, as `<C-x><C-o>`
 * does; with one, it is the list's next row while no menu shows.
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

/** Only the line's provider answers a model of this language. */
export const LINE_LANGUAGE = "devhub-command-line";

/** The page's listeners let the events of an element with this class through. */
export const LINE_EDITOR = "devhub-line-editor";

/** For the line's probe. */
const made = new WeakMap<Element, LineEditor>();

export function lineEditorIn(root: Element): LineEditor | undefined {
  return made.get(root);
}

let registered = false;

export interface LineEditorOptions {
  readonly root: HTMLElement;
  /** The oldest is first. */
  readonly history: readonly string[];
  /** `'<,'>`, or a line that failed. */
  readonly start: string;
  readonly complete: LineCompleter;
  readonly submit: (text: string) => void;
  readonly cancel: () => void;
  /** For what is drawn of the text typed so far (`:s`'s matches). */
  readonly edited?: (text: string) => void;
  /** Takes a completion's failure. */
  readonly say: (text: string) => void;
  readonly commands: BoundCommands;
  /** The Editor's it is opened in; default: its own. */
  readonly shared?: SharedServices;
  readonly optionIsMeta: () => boolean;
  /**
   * The rows under the line (the `:` line's history, `CommandLine.tsx`). With
   * it the lines run before are these rows, not lines of the buffer above the
   * one typed.
   */
  readonly list?: LineList;
}

export interface LineList {
  /**
   * Chooses the row `by` rows on (`movedTo`); or, returned, the line to put in
   * the field (one typed before).
   */
  move(by: number): string | undefined;
  page(): number;
  selected(): string | undefined;
  clear(): void;
}

/** `column` is where it starts. */
interface TypedPart {
  readonly column: number;
  readonly text: string;
}

export class LineEditor {
  readonly #editor: monaco.editor.IStandaloneCodeEditor;
  readonly #model: monaco.editor.ITextModel;
  readonly #engine: Engine;
  readonly #menu: ReturnType<typeof windowMenu>;
  #pasted: string | undefined;
  readonly #disposables: { dispose(): void }[] = [];
  #closed = false;
  #text: string;
  readonly #suggest: SuggestInternals;
  /** The menu is to open with its first item selected. */
  #tabOpens = false;
  /** A key is being handled: the engine takes Monaco's cursors after it. */
  #inKey = false;
  /** What was typed where the selected item now is. */
  #typed: TypedPart | undefined;
  /** What `#typed` was when the key being handled came: kept by a key that moves the selection, put back by one that cancels the menu. */
  #typedBefore: TypedPart | undefined;

  constructor(private readonly options: LineEditorOptions) {
    if (!registered) {
      monaco.languages.register({ id: LINE_LANGUAGE });
      registered = true;
    }
    // The line is made whether the Editor's theme has come or not; its look is
    // worn when it does.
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
    // The theme came after the line opened, or changed.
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
   * The root is one line of the editor high, so the lines run before (above it,
   * as history) never show a sliver.
   */
  #fitHeight(): void {
    this.options.root.style.height = `${String(this.#editor.getOption(monaco.editor.EditorOption.lineHeight))}px`;
  }

  get text(): string {
    return this.#text;
  }

  get mode(): string {
    return this.#engine.mode;
  }

  /** 0-based, in the cursor's line. */
  get caret(): number {
    return this.#head().column - 1;
  }

  get focused(): boolean {
    return this.#editor.hasTextFocus();
  }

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

  /** Asked for by no key of the engine's: a press on a row. */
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
    if (engine.mode === "insert" && key === "<Tab>") {
      if (this.#menu.visible()) {
        // Taken, or the first when none is selected yet.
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
   * In place of what was typed. A move made by no key (the first item showing
   * after `<Tab>`, a press on a row) gives the engine Monaco's cursor.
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

  /** After a change made by no key. */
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
 * Makes one line out of sight, without the keys, types a key in it and drops
 * it: the first Monaco editor of a document and the line's own first run (its
 * engine, its listeners, a key typed) cost some 120 ms once, which every later
 * line does not pay. Done before any Editor is drawn, so Monaco's first editor
 * is made before an Editor's, a code view's or a picker's preview too.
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
    // An engine's and Monaco's paths for an edit run once here.
    line.key("x");
    line.dispose();
  } finally {
    root.remove();
  }
}
