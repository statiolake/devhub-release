/**
 * The buffers' text models (`docs/editor.md` "Files on the Workspace's
 * machine", "Large files"): one per loaded buffer, made empty for a file and
 * made again from its text once it is read, and what changes one from
 * outside the engines, every window's cursors on it carried through.
 *
 * Only an engine's call, or what is run by `changing`, changes a model; a
 * change made otherwise is counted (`outsideChanges`), and none may be.
 */

import { oneCaret, placesOf } from "../core/types";
import { filetypeBinding, languageForPath } from "../monaco/languageConfig";
import { MonacoBuffer } from "../monaco/buffer";
import { monaco } from "../monaco/load";
import type { OptionStore } from "../core/optionStore";
import { cursorsThrough, outsideEdit, reload } from "../core/reload";
import type { CursorPlaces, TextEdit } from "../core/types";
import {
  bufferOf,
  type BufferEntry,
  type BufferNumber,
  type Session,
  type WindowId,
} from "../session/model";
import type { Mounted } from "./editorWindows";
import { loadingFile } from "./files";
import { Loaded } from "./loaded";

/** What the texts need of the controller (`EditorController.textsTarget`). */
export interface BufferTextsTarget {
  readonly session: Session;
  readonly options: OptionStore;
  readonly mounted: ReadonlyMap<WindowId, Mounted>;
  /** A text kept for buffer `number` is still to come back over its file's (`EditorPersistence.keeps`). */
  keeps(number: BufferNumber): boolean;
  /** Run `f` as one engine call of `m`'s. */
  run<T>(m: Mounted, f: () => T): T;
}

/** The language of a file, by its name; plain text without one. */
function languageFor(entry: BufferEntry): string {
  return entry.list?.language ?? languageForPath(entry.file?.path);
}

export class BufferTexts {
  private readonly loaded = new Map<BufferNumber, Loaded>();
  private generation = 0;
  /** Models no buffer has any more, until the engines have let go of them (`disposeLeft`). */
  private readonly left: monaco.editor.ITextModel[] = [];
  private inside = 0;
  /** Changes to a model made outside an engine call: none may happen. */
  outsideChanges = 0;
  /** An IME composition is under way: Monaco types it into the model itself. */
  composing = false;

  constructor(private readonly editor: BufferTextsTarget) {
    // `editor.language`: the text model's language, `:set editor.language` its `setModelLanguage`.
    editor.options.bind(
      "editor.language",
      filetypeBinding((buffer) => this.loaded.get(buffer.id)?.model),
    );
  }

  /** The loaded buffers. */
  get models(): ReadonlyMap<BufferNumber, Loaded> {
    return this.loaded;
  }

  /** Run `f`, which may change a model: an engine's call, or what changes one from outside them. */
  changing<T>(f: () => T): T {
    this.inside += 1;
    try {
      return f();
    } finally {
      this.inside -= 1;
    }
  }

  /** Buffer `number`'s model: a file's is empty until main has read it, a list's has its own text (`ListContent`). */
  load(number: BufferNumber): Loaded {
    if (this.loaded.has(number))
      throw new Error(
        `editor page: buffer ${String(number)} is loaded already`,
      );
    const entry = bufferOf(this.editor.session, number);
    const model = this.newModel(number, entry.list?.text ?? "", entry);
    this.generation += 1;
    const loaded = new Loaded(
      number,
      { model, gen: this.generation },
      () => this.editor.keeps(number),
      entry.file === undefined ? undefined : loadingFile(),
    );
    this.loaded.set(number, loaded);
    return loaded;
  }

  /** Buffer `number` has no text any more; its model goes at `disposeLeft`. */
  unload(number: BufferNumber): void {
    const old = this.loaded.get(number);
    if (old === undefined) return;
    this.left.push(old.model);
    this.loaded.delete(number);
  }

  /** The models left go: no engine on the call stack uses them now. */
  disposeLeft(): void {
    for (const model of this.left.splice(0)) model.dispose();
  }

  /**
   * A text model for buffer `number`: its language (`language`, else the
   * file name's), the startup options, the count of outside changes.
   */
  private newModel(
    number: BufferNumber,
    text: string,
    entry: BufferEntry,
    language = languageFor(entry),
  ): monaco.editor.ITextModel {
    const model = monaco.editor.createModel(text, language);
    const buffer = new MonacoBuffer(number, model);
    this.editor.options.attach(buffer);
    // A new language (`:set editor.language`, a rename): the values looked
    // up by it, in the model's own indent options too.
    model.onDidChangeLanguage(() => {
      this.editor.options.attach(buffer);
    });
    model.onWillDispose(() => {
      this.editor.options.detach(buffer);
    });
    model.onDidChangeContent(() => {
      if (this.inside === 0 && !this.composing) this.outsideChanges += 1;
    });
    return model;
  }

  /**
   * A file buffer's text, as it is read: a new model made from it, not
   * `setValue` on the empty one, since Monaco decides a model's large-file
   * mode (no tokens, no wrapping, no folding: `isTooLargeForTokenization`)
   * only when it makes it. The new model keeps the old one's indent options
   * (a file's indentation is not detected: `:set` decides it) and its
   * language (a `:set editor.language` holds over a reload), and its undo
   * starts at this text. The windows on it start again (`gen`), and the old
   * model goes once they have let go of it.
   */
  retext(loaded: Loaded, text: string): void {
    const old = loaded.model;
    const entry = bufferOf(this.editor.session, loaded.number);
    const o = old.getOptions();
    this.generation += 1;
    this.changing(() => {
      const model = this.newModel(
        loaded.number,
        text,
        entry,
        old.getLanguageId(),
      );
      model.updateOptions({
        tabSize: o.tabSize,
        indentSize: o.indentSize,
        insertSpaces: o.insertSpaces,
      });
      loaded.renew(model, this.generation);
    });
    this.left.push(old);
  }

  /** The windows whose engines are on `loaded`'s text. */
  private windowsOn(loaded: Loaded): Mounted[] {
    return [...this.editor.mounted.values()].filter(
      (m) => m.model === loaded.model && m.gen === loaded.gen,
    );
  }

  /**
   * Change `loaded`'s text by `change`, given the text and the cursors an
   * undo of it goes back to; each window's cursors on it, before the change.
   */
  private changeText(
    loaded: Loaded,
    change: (lines: MonacoBuffer, undoTo: CursorPlaces) => void,
  ): ReadonlyMap<Mounted, CursorPlaces> {
    const on = this.windowsOn(loaded);
    const before = new Map(on.map((m) => [m, placesOf(m.engine.cursors)]));
    const origin = { lineNumber: 1, column: 1 };
    const undoTo = on[0]
      ? (before.get(on[0]) as CursorPlaces)
      : oneCaret(origin);
    this.changing(() => {
      change(
        on[0]?.lines ?? new MonacoBuffer(loaded.number, loaded.model),
        undoTo,
      );
    });
    return before;
  }

  /**
   * Make `loaded`'s text `text` as one undo step of the least line edits
   * (`core/reload.ts`): the edits, and each window's cursors before them.
   */
  become(
    loaded: Loaded,
    text: string,
  ): {
    readonly edits: readonly TextEdit[];
    readonly before: ReadonlyMap<Mounted, CursorPlaces>;
  } {
    let edits: readonly TextEdit[] = [];
    const before = this.changeText(loaded, (lines, undoTo) => {
      edits = reload(lines, text, undoTo);
    });
    return { edits, before };
  }

  /**
   * A language server's edits to a buffer (`EditTarget.edit`): one undo
   * step (`outsideEdit`), every window's cursors on it carried through.
   */
  edit(buffer: BufferNumber, batches: readonly (readonly TextEdit[])[]): void {
    const loaded = this.loaded.get(buffer);
    if (!loaded)
      throw new Error(`editor page: buffer ${String(buffer)} is not loaded`);
    const before = this.changeText(loaded, (lines, undoTo) => {
      outsideEdit(lines, undoTo, batches);
    });
    for (const [m, set] of before) {
      this.editor.run(m, () => {
        m.engine.handleViewCursors(
          batches.reduce((places, edits) => cursorsThrough(places, edits), set),
        );
      });
    }
  }

  /**
   * A list buffer's text replaced in the session (an output run again,
   * `:lsp info` following its buffer): into its model with no undo step
   * and not modified; each window's cursors stay on their lines, as far as
   * the text reaches.
   */
  replaceListText(buffer: BufferNumber): void {
    const text = this.editor.session.buffers.get(buffer)?.list?.text;
    const loaded = this.loaded.get(buffer);
    if (text === undefined || !loaded) return;
    const model = loaded.model;
    if (model.getValue() === text) return;
    const on = this.windowsOn(loaded);
    const before = new Map(on.map((m) => [m, placesOf(m.engine.cursors)]));
    this.changing(() => {
      model.applyEdits([{ range: model.getFullModelRange(), text }]);
    });
    loaded.saved();
    const last = model.getLineCount();
    for (const m of on) {
      const was = before.get(m)!;
      const head = was.cursors[was.primary]!.head;
      const lineNumber = Math.min(head.lineNumber, last);
      const at = {
        lineNumber,
        column: Math.min(head.column, model.getLineMaxColumn(lineNumber)),
      };
      // After the effects are carried out: not a command inside another.
      queueMicrotask(() => {
        if (this.editor.mounted.get(m.window) !== m) return;
        this.editor.run(m, () => {
          m.engine.handleViewCursors(oneCaret(at));
        });
      });
    }
  }

  /**
   * Text added at the end of a list buffer in the session
   * (`listBuffer.append`): into its model with no undo step and not
   * modified; when it follows, each window whose cursor was on the last
   * line goes to the new last line.
   */
  appendToList(buffer: BufferNumber, text: string, follow: boolean): void {
    const loaded = this.loaded.get(buffer);
    if (!loaded || text === "") return;
    const model = loaded.model;
    const last = model.getLineCount();
    const on = this.windowsOn(loaded).filter(
      (m) =>
        m.engine.cursors.cursors[m.engine.cursors.primary].head.lineNumber ===
        last,
    );
    const end = model.getFullModelRange().getEndPosition();
    this.changing(() => {
      model.applyEdits([
        {
          range: new monaco.Range(
            end.lineNumber,
            end.column,
            end.lineNumber,
            end.column,
          ),
          text,
        },
      ]);
    });
    loaded.saved();
    if (!follow) return;
    const head = { lineNumber: model.getLineCount(), column: 1 };
    for (const m of on) {
      this.editor.run(m, () => {
        m.engine.handleViewCursors(oneCaret(head));
      });
    }
  }
}
