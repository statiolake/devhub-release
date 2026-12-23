/**
 * The picker's preview: a read-only Monaco
 * editor on the selected item's file, its line revealed in the middle and
 * highlighted (and a grep match on it). It never takes the focus or a key:
 * the query's input keeps them, and the pointer passes through it
 * (`editor.css`).
 *
 * A file a buffer has loaded is shown from the buffer's model, unsaved
 * changes included, once that buffer has read it: one file is never read
 * twice at a time. Any other is read through main (`readFile`) into a model
 * of the preview's own, kept while the picker is open and disposed with it.
 * What is drawn is the selected row's: another file's text goes as the row
 * is selected, and until its own comes the pane says what is read
 * (`PreviewSaid`).
 */

import { RETRY_LABEL } from "../../../model/noticeWords";
import type { EditorFileReadWire } from "../../../ipc/editorFiles";
import { baseName } from "../../../model/pathNames";
import { monaco } from "../../monaco/load";
import { unopenedOf, type UnopenedFile } from "../files";
import { layoutOnResize } from "../layoutOnResize";
import { editorOptions, fontOptions, wrappingFor } from "../../monaco/options";
import { languageForPath } from "../../monaco/languageConfig";
import { THEME_NAME } from "../../monaco/theme";
import { failureWords } from "../../../shell/failure";

/** What the preview shows: a file (absolute), and where in it. */
export interface ItemPreviewTarget {
  readonly path: string;
  /** The 1-based line to reveal and highlight. */
  readonly line?: number;
  /** A match on that line: UTF-16 columns, 1-based; `length` 0 for none. */
  readonly column?: number;
  readonly length?: number;
}

export interface ItemPreviewPorts {
  /**
   * What the buffer that has the file loaded shows, once it is read: its
   * text, or why it was not opened. Nothing when no buffer has it.
   */
  loaded(
    path: string,
  ): Promise<monaco.editor.ITextModel | UnopenedFile | undefined>;
  /** A file of more than `atMost` bytes is not read: it says it is large. */
  readFile(path: string, atMost: number): Promise<EditorFileReadWire>;
  readonly font: {
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly lineHeight: number;
  };
}

/** Files bigger than this are not previewed (a log, a bundle). */
const MAX_PREVIEW = 2 * 1024 * 1024;

/** What the pane says in the text's place. */
export type PreviewSaid =
  /** The file (its path) is being read. */
  | { readonly kind: "reading"; readonly path: string }
  /** There is no text to show, and nothing went wrong. */
  | { readonly kind: "note"; readonly text: string }
  | { readonly kind: "unopened"; readonly file: UnopenedFile };

type Read =
  | { readonly kind: "model"; readonly model: monaco.editor.ITextModel }
  | Exclude<PreviewSaid, { readonly kind: "reading" }>;

const TOO_LARGE: Read = {
  kind: "note",
  text: "プレビューするには大きすぎます。",
};

export class ItemPreview {
  private readonly editor: monaco.editor.IStandaloneCodeEditor;
  private readonly own = new Map<string, Promise<Read>>();
  private readonly decorations: monaco.editor.IEditorDecorationsCollection;
  private target: ItemPreviewTarget | undefined;
  private shown: string | undefined;
  /** The file whose text, or why there is none, is drawn or on its way. */
  private path: string | undefined;
  private disposed = false;
  private readonly unlayout: () => void;

  constructor(
    host: HTMLElement,
    private readonly ports: ItemPreviewPorts,
    /** What stands in the text's place: the pane's to draw. */
    private readonly say: (said: PreviewSaid | undefined) => void,
  ) {
    this.editor = monaco.editor.create(host, {
      ...editorOptions(null),
      readOnly: true,
      domReadOnly: true,
      theme: THEME_NAME,
      ...fontOptions(ports.font),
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

  show(target: ItemPreviewTarget | undefined): void {
    const key =
      target === undefined
        ? ""
        : `${target.path}:${String(target.line)}:${String(target.column)}`;
    if (key === this.shown) return;
    this.shown = key;
    this.target = target;
    if (target?.path !== this.path) {
      this.path = target?.path;
      this.editor.setModel(null);
      this.say(target && { kind: "reading", path: target.path });
    }
    if (target === undefined) return;
    // One read already (or a buffer's) answers before the next frame.
    void this.read(target.path).then((read) => {
      if (this.disposed || this.shown !== key) return;
      if (read.kind !== "model") {
        this.editor.setModel(null);
        this.say(read);
        return;
      }
      this.say(undefined);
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

  /** The file shown is read again: its pane waits for it as at first. */
  private readAgain(): void {
    this.shown = undefined;
    this.path = undefined;
    this.show(this.target);
  }

  private reveal(
    target: ItemPreviewTarget,
    model: monaco.editor.ITextModel,
  ): void {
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

  private async read(path: string): Promise<Read> {
    const loaded = await this.ports.loaded(path);
    if (loaded !== undefined)
      return "summary" in loaded
        ? { kind: "unopened", file: this.retried(loaded) }
        : { kind: "model", model: loaded };
    if (this.disposed) return { kind: "note", text: "" };
    let read = this.own.get(path);
    if (!read) {
      read = this.readOwn(path);
      this.own.set(path, read);
    }
    return read;
  }

  /** `file`, whose button reads it for this pane too. */
  private retried(file: UnopenedFile): UnopenedFile {
    const { again } = file;
    if (again === undefined) return file;
    return {
      ...file,
      again: {
        label: again.label,
        run: () => {
          again.run();
          this.readAgain();
        },
      },
    };
  }

  private async readOwn(path: string): Promise<Read> {
    let file: EditorFileReadWire;
    try {
      file = await this.ports.readFile(path, MAX_PREVIEW);
    } catch (error: unknown) {
      file = { kind: "refused", reason: failureWords(error), failed: true };
    }
    switch (file.kind) {
      case "absent":
        return { kind: "note", text: "ファイルがありません。" };
      case "large":
        return TOO_LARGE;
      case "refused": {
        if (file.failed !== true) return { kind: "note", text: file.reason };
        // Not kept: the row chosen again reads it again.
        this.own.delete(path);
        return {
          kind: "unopened",
          file: unopenedOf(baseName(path), file, {
            label: RETRY_LABEL,
            run: () => {
              this.readAgain();
            },
          }),
        };
      }
      case "text":
        return {
          kind: "model",
          model: monaco.editor.createModel(file.text, languageForPath(path)),
        };
    }
  }
}
