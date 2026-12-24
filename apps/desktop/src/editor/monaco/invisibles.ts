/**
 * Invisible and confusable characters made visible (`docs/editor.md`
 * "Invisible characters"), as Vim's `'list'` (`nbsp`) and VS Code's
 * `unicodeHighlight.invisibleCharacters` do. Monaco's own highlighter is not
 * loaded and its locale tables are not ours to depend on (NBSP is "invisible"
 * only in some of its locales), so the page marks the characters itself, with
 * decorations: a pure scan of a line (`scanLine`) and the collection that
 * keeps a model's marks (`InvisibleMarks`).
 */

import type { EditorSettingKey } from "../../model/editorSettings";
import type { OptionValue } from "../core/context";
import { monaco } from "./load";

/** What a mark looks like. */
export type InvisibleKind =
  /** NBSP: a space that is not one (`nbsp`), the one marked by default. */
  | "nbsp"
  /** U+2000-U+200A, U+202F, U+205F: spaces of another width. */
  | "space"
  /** U+3000: legitimate in Japanese prose, marked only under `editor.show_whitespace`, faintly. */
  | "ideographic"
  /** Takes no width: a box with its code point is shown in its place. */
  | "zerowidth"
  /** DEL and the C1 controls (Monaco's `renderControlCharacters` takes C0). */
  | "control";

export interface InvisibleMark {
  /** UTF-16 offsets into the line. */
  readonly from: number;
  readonly to: number;
  readonly kind: InvisibleKind;
  /** The code point, for the label of the kinds drawn as a box. */
  readonly codePoint: number;
}

/** How much is marked: `off`, the default set, or `editor.show_whitespace` (also U+3000). */
export type InvisibleMode = "off" | "on" | "list";

/** How much a window marks, by its settings read with `get`. */
export function invisibleMode(
  get: (key: EditorSettingKey) => OptionValue,
): InvisibleMode {
  if (get("editor.show_whitespace") === true) return "list";
  return get("editor.mark_invisibles") === true ? "on" : "off";
}

const SPACES = new Set<number>([
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008,
  0x2009, 0x200a, 0x202f, 0x205f,
]);

/** Zero-width, joiners, direction marks and formatting, and the blank "letters". */
const ZERO_WIDTH = new Set<number>([
  0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, 0x200b,
  0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c,
  0x202d, 0x202e, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067,
  0x2068, 0x2069, 0x206a, 0x206b, 0x206c, 0x206d, 0x206e, 0x206f, 0x3164,
  0xfeff, 0xffa0, 0xfff9, 0xfffa, 0xfffb,
]);

/** The kind of `cp`, if it is marked. */
export function invisibleKind(cp: number): InvisibleKind | undefined {
  if (cp === 0xa0) return "nbsp";
  if (SPACES.has(cp)) return "space";
  if (cp === 0x3000) return "ideographic";
  if (ZERO_WIDTH.has(cp)) return "zerowidth";
  if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return "control";
  return undefined;
}

/** Printable ASCII and tabs hold none of them: the quick test before a scan. */
const PLAIN = /^[\t\x20-\x7e]*$/;

/** The marks of `line`; U+3000 only for `mode` "list". */
export function scanLine(
  line: string,
  mode: InvisibleMode = "on",
): InvisibleMark[] {
  const marks: InvisibleMark[] = [];
  if (mode === "off" || PLAIN.test(line)) return marks;
  for (let i = 0; i < line.length; i++) {
    const cp = line.charCodeAt(i);
    const kind = invisibleKind(cp);
    if (kind === undefined || (kind === "ideographic" && mode !== "list"))
      continue;
    marks.push({ from: i, to: i + 1, kind, codePoint: cp });
  }
  return marks;
}

/** `U+200B`'s label: the code point in hex, at least four digits. */
export function codeLabel(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, "0");
}

/** A text of more than this is not scanned (Monaco's large-file mode is far past it). */
const SCAN_MAX_LINES = 100_000;

/** Whether `model` is too long for its characters to be marked: the status bar says so (`pageChrome.ts`). */
export function unscanned(model: monaco.editor.ITextModel): boolean {
  return model.getLineCount() > SCAN_MAX_LINES;
}

function decoration(
  line: number,
  m: InvisibleMark,
): monaco.editor.IModelDeltaDecoration {
  const range = new monaco.Range(line, m.from + 1, line, m.to + 1);
  const options: monaco.editor.IModelDecorationOptions = {
    inlineClassName: `devhub-invisible devhub-invisible-${m.kind}`,
    stickiness:
      monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
  };
  if (m.kind === "zerowidth" || m.kind === "control") {
    options.before = {
      content: codeLabel(m.codePoint),
      inlineClassName: "devhub-invisible-label",
      cursorStops: monaco.editor.InjectedTextCursorStops.None,
    };
  }
  return { range, options };
}

/**
 * The marks of one model, kept as decorations and refreshed (once per
 * burst of edits) as the text changes.
 */
export class InvisibleMarks {
  private readonly collection: monaco.editor.IEditorDecorationsCollection;
  private mode: InvisibleMode = "off";
  private pending = false;
  private readonly listener: monaco.IDisposable;

  constructor(private readonly editor: monaco.editor.ICodeEditor) {
    this.collection = editor.createDecorationsCollection();
    this.listener = editor.onDidChangeModelContent(() => {
      if (this.mode === "off" || this.pending) return;
      this.pending = true;
      queueMicrotask(() => {
        this.pending = false;
        this.refresh();
      });
    });
  }

  setMode(mode: InvisibleMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.refresh();
  }

  /** The decorations now. */
  refresh(): void {
    const model = this.editor.getModel();
    if (this.mode === "off" || !model || unscanned(model)) {
      this.collection.clear();
      return;
    }
    const out: monaco.editor.IModelDeltaDecoration[] = [];
    for (let n = 1; n <= model.getLineCount(); n++) {
      for (const m of scanLine(model.getLineContent(n), this.mode)) {
        out.push(decoration(n, m));
      }
    }
    this.collection.set(out);
  }

  dispose(): void {
    this.listener.dispose();
    this.collection.clear();
  }
}
