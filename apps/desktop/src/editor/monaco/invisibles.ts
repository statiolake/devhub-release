/**
 * Invisible and confusable characters made visible: `docs/editor.md` "Invisible
 * characters".
 */

import type { TextSpan } from "../../model/textParts";
import type { SettingValue } from "../../model/settingLayers";
import { codeLabel } from "../../model/hexText";
import { isNotDrawn } from "../../model/unseenCharacters";
import type { EditorSettingKey } from "../../model/editorSettings";
import { monaco } from "./load";

export type InvisibleKind =
  | "nbsp"
  | "space"
  | "ideographic"
  | "zerowidth"
  | "control";

export interface InvisibleMark extends TextSpan {
  readonly kind: InvisibleKind;
  readonly codePoint: number;
}

/** `list` marks U+3000 too. */
export type InvisibleMode = "off" | "on" | "list";

export function invisibleMode(
  get: (key: EditorSettingKey) => SettingValue,
): InvisibleMode {
  if (get("editor.show_whitespace") === true) return "list";
  return get("editor.mark_invisibles") === true ? "on" : "off";
}

const SPACES = new Set<number>([
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008,
  0x2009, 0x200a, 0x202f, 0x205f,
]);

/**
 * The flags of England, Scotland and Wales: a black flag and tag characters,
 * drawn as the one emoji. After any other text the tags are unseen.
 */
const TAG_FLAGS = new RegExp(
  `\u{1f3f4}(?:${["gbeng", "gbsct", "gbwls"]
    .map((region) =>
      Array.from(region, (c) =>
        String.fromCodePoint(0xe0000 + c.charCodeAt(0)),
      ).join(""),
    )
    .join("|")})\u{e007f}`,
  "uy",
);

export function invisibleKind(cp: number): InvisibleKind | undefined {
  if (cp === 0xa0) return "nbsp";
  if (SPACES.has(cp)) return "space";
  if (cp === 0x3000) return "ideographic";
  if (isNotDrawn(String.fromCodePoint(cp))) return "zerowidth";
  if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return "control";
  return undefined;
}

/** None of them is in such a line: the quick test before a scan. */
const PLAIN = /^[\t\x20-\x7e]*$/;

export function scanLine(
  line: string,
  mode: InvisibleMode = "on",
): InvisibleMark[] {
  const marks: InvisibleMark[] = [];
  if (mode === "off" || PLAIN.test(line)) return marks;
  let end: number;
  for (let i = 0; i < line.length; i = end) {
    const cp = line.codePointAt(i) ?? 0;
    end = i + (cp > 0xffff ? 2 : 1);
    if (cp === 0x1f3f4) {
      TAG_FLAGS.lastIndex = i;
      if (TAG_FLAGS.test(line)) end = TAG_FLAGS.lastIndex;
      continue;
    }
    const kind = invisibleKind(cp);
    if (kind === undefined || (kind === "ideographic" && mode !== "list"))
      continue;
    marks.push({ start: i, end, kind, codePoint: cp });
  }
  return marks;
}

const SCAN_MAX_LINES = 100_000;

export function unscanned(model: monaco.editor.ITextModel): boolean {
  return model.getLineCount() > SCAN_MAX_LINES;
}

function decoration(
  line: number,
  m: InvisibleMark,
): monaco.editor.IModelDeltaDecoration {
  const range = new monaco.Range(line, m.start + 1, line, m.end + 1);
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
