/**
 * The picker's preview (`docs/editor-tasks.md` P1): a read-only Monaco
 * editor on the selected item's file, its line revealed in the middle and
 * highlighted (and a grep match on it). It never takes the focus or a key:
 * the query's input keeps them, and the pointer passes through it
 * (`editor.css`).
 *
 * A file a buffer has loaded is shown from the buffer's model, unsaved
 * changes included; any other is read through main (`readFile`) into a
 * model of the preview's own, kept while the picker is open and disposed
 * with it.
 */

import type { EditorFileReadWire } from "../../../ipc/contract";
import { monaco } from "../../monaco/load";
import { layoutOnResize } from "../layoutOnResize";
import { editorOptions, wrappingFor } from "../../monaco/options";
import { languageForPath } from "../../monaco/languageConfig";
import { THEME_NAME } from "../../monaco/theme";

/** What the preview shows: a file (absolute), and where in it. */
export interface PreviewTarget {
  readonly path: string;
  /** The 1-based line to reveal and highlight. */
  readonly line?: number;
  /** A match on that line: UTF-16 columns, 1-based; `length` 0 for none. */
  readonly column?: number;
  readonly length?: number;
}

export interface PreviewPorts {
  /** The model of the buffer that has the file loaded, if one has. */
  loadedModel(path: string): monaco.editor.ITextModel | undefined;
  /** A file of more than `atMost` bytes is not read: it says it is large. */
  readFile(path: string, atMost: number): Promise<EditorFileReadWire>;
  readonly font: { readonly fontFamily: string; readonly fontSize: number };
}

/** Files bigger than this are not previewed (a log, a bundle). */
const MAX_PREVIEW = 2 * 1024 * 1024;

type Read =
  | { readonly kind: "model"; readonly model: monaco.editor.ITextModel }
  | { readonly kind: "note"; readonly text: string };

export class Preview {
  private readonly editor: monaco.editor.IStandaloneCodeEditor;
  private readonly own = new Map<string, Promise<Read>>();
  private readonly decorations: monaco.editor.IEditorDecorationsCollection;
  private shown: string | undefined;
  private disposed = false;
  private readonly unlayout: () => void;

  constructor(
    host: HTMLElement,
    private readonly note: HTMLElement,
    private readonly ports: PreviewPorts,
  ) {
    this.editor = monaco.editor.create(host, {
      ...editorOptions(null),
      readOnly: true,
      domReadOnly: true,
      theme: THEME_NAME,
      fontFamily: ports.font.fontFamily,
      fontSize: ports.font.fontSize,
      wordWrap: "off",
      lineNumbers: "on",
      lineNumbersMinChars: 3,
      renderLineHighlight: "none",
      scrollBeyondLastLine: false,
      model: null,
    });
    this.decorations = this.editor.createDecorationsCollection();
    this.unlayout = layoutOnResize(this.editor, host);
  }

  show(target: PreviewTarget | undefined): void {
    const key =
      target === undefined
        ? ""
        : `${target.path}:${String(target.line)}:${String(target.column)}`;
    if (key === this.shown) return;
    this.shown = key;
    if (target === undefined) {
      this.editor.setModel(null);
      this.setNote("");
      return;
    }
    void this.read(target.path).then((read) => {
      if (this.disposed || this.shown !== key) return;
      if (read.kind === "note") {
        this.editor.setModel(null);
        this.setNote(read.text);
        return;
      }
      this.setNote("");
      if (this.editor.getModel() !== read.model) {
        // A loaded buffer's model may be large: measured by the DOM, its
        // every line would be (`wrappingFor`).
        this.editor.updateOptions({
          wrappingStrategy: wrappingFor(read.model),
        });
        this.editor.setModel(read.model);
      }
      this.reveal(target, read.model);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.unlayout();
    this.editor.dispose();
    for (const read of this.own.values()) {
      void read.then((r) => {
        if (r.kind === "model") r.model.dispose();
      });
    }
    this.own.clear();
  }

  private setNote(text: string): void {
    this.note.textContent = text;
    this.note.hidden = text === "";
  }

  private reveal(target: PreviewTarget, model: monaco.editor.ITextModel): void {
    const line = target.line;
    if (line === undefined || line > model.getLineCount()) {
      this.decorations.clear();
      this.editor.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
      return;
    }
    const decorations: monaco.editor.IModelDeltaDecoration[] = [
      {
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: "devhub-picker-preview-line" },
      },
    ];
    const column = target.column;
    if (column !== undefined && (target.length ?? 0) > 0) {
      decorations.push({
        range: new monaco.Range(
          line,
          column,
          line,
          column + (target.length ?? 0),
        ),
        options: { inlineClassName: "devhub-picker-preview-match" },
      });
    }
    this.decorations.set(decorations);
    this.editor.revealLineInCenter(line, monaco.editor.ScrollType.Immediate);
  }

  private read(path: string): Promise<Read> {
    const loaded = this.ports.loadedModel(path);
    if (loaded) return Promise.resolve({ kind: "model", model: loaded });
    let read = this.own.get(path);
    if (!read) {
      read = this.ports.readFile(path, MAX_PREVIEW).then(
        (file): Read => {
          if (file.kind === "absent") {
            return { kind: "note", text: "The file is not there." };
          }
          if (file.kind === "refused")
            return { kind: "note", text: file.reason };
          if (file.kind === "large")
            return { kind: "note", text: "Too big to preview." };
          if (file.text.length > MAX_PREVIEW) {
            return { kind: "note", text: "Too big to preview." };
          }
          return {
            kind: "model",
            model: monaco.editor.createModel(file.text, languageForPath(path)),
          };
        },
        (error: unknown): Read => ({ kind: "note", text: String(error) }),
      );
      this.own.set(path, read);
    }
    return read;
  }
}
