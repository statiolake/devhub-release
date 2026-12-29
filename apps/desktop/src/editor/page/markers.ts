/**
 * A buffer's diagnostics drawn in the theme's roles, as `editor.diagnostics.*`
 * asks (`docs/language-servers.md` "What the client does"): the
 * underline as Monaco markers (one set per model), the signs and the
 * virtual text as each window's decorations.
 */

import { severityClass } from "../../shell/components/SeverityMark";
import { rangeInLine } from "../../model/rangeInLine";
import { firstSaid } from "../../model/cutText";
import { lineEnd } from "../core/buffer";
import type { Decoration } from "../../../../../packages/extension-api/devhub";
import { SEVERITY_RANK, type Diagnostic } from "../../model/languageRequests";
import type { DiagnosticDrawing } from "../core/options/diagnosticopt";
import { monaco } from "../monaco/load";

/** A severity as Monaco names it. */
export function markerSeverity(
  severity: Diagnostic["severity"],
): monaco.MarkerSeverity {
  return {
    error: monaco.MarkerSeverity.Error,
    warning: monaco.MarkerSeverity.Warning,
    info: monaco.MarkerSeverity.Info,
    hint: monaco.MarkerSeverity.Hint,
  }[severity];
}

/** A diagnostic as Monaco's marker: the squiggle takes the theme's role for its severity. */
export function markerOf(d: Diagnostic): monaco.editor.IMarkerData {
  return {
    startLineNumber: d.range.startLineNumber,
    startColumn: d.range.startColumn,
    endLineNumber: d.range.endLineNumber,
    endColumn: d.range.endColumn,
    severity: markerSeverity(d.severity),
    message: d.message,
    ...(d.source === undefined ? {} : { source: d.source }),
    ...(d.code === undefined ? {} : { code: d.code }),
    ...(d.tags === undefined
      ? {}
      : {
          tags: d.tags.map((tag) =>
            tag === "unnecessary"
              ? monaco.MarkerTag.Unnecessary
              : monaco.MarkerTag.Deprecated,
          ),
        }),
  };
}

const OWNER = "devhub-diagnostics";

/** Markers on models, set only when what is drawn changes. */
export class MarkerSync {
  readonly #drawn = new WeakMap<monaco.editor.ITextModel, string>();

  set(model: monaco.editor.ITextModel, list: readonly Diagnostic[]): void {
    if (model.isDisposed()) return;
    const markers = list.map(markerOf);
    const key = markers.length === 0 ? "" : JSON.stringify(markers);
    if ((this.#drawn.get(model) ?? "") === key) return;
    this.#drawn.set(model, key);
    monaco.editor.setModelMarkers(model, OWNER, markers);
  }
}

/** What one window draws of its buffer's diagnostics besides the underline. */
export interface WindowDiagnosticsDrawing {
  readonly drawing: DiagnosticDrawing;
  /** The buffer's diagnostics, sorted (`sortDiagnostics`). */
  readonly list: readonly Diagnostic[];
  /** The primary cursor's line. */
  readonly cursorLine: number;
}

/**
 * One line's virtual text: the first line of the worst one's message (the
 * first of the worst, in the sorted order), in that one's severity, and
 * `+N` for the others starting on the line. Its icon is the severity's
 * (`.mac-severity`), drawn before it.
 */
export function virtualTextOf(onLine: readonly Diagnostic[]): {
  readonly text: string;
  readonly severity: Diagnostic["severity"];
} {
  const worst = onLine.reduce((a, b) =>
    SEVERITY_RANK[b.severity] < SEVERITY_RANK[a.severity] ? b : a,
  );
  return {
    text: `${firstSaid(worst.message)}${onLine.length > 1 ? ` +${String(onLine.length - 1)}` : ""}`,
    severity: worst.severity,
  };
}

/**
 * A window's signs and virtual text (`editor.diagnostics.*`), as decorations of
 * its own editor (each window has its cursor line). The sign column is
 * Monaco's glyph margin, on while the buffer has a diagnostic to sign
 * (Neovim's `'signcolumn'` `auto`). Drawn again only when what is drawn
 * changes.
 */
export class WindowDiagnostics {
  readonly #drawn = new WeakMap<
    monaco.editor.ICodeEditor,
    {
      key: string;
      decorations: monaco.editor.IEditorDecorationsCollection;
      inline: InlineDiagnostics;
    }
  >();

  set(editor: monaco.editor.ICodeEditor, what: WindowDiagnosticsDrawing): void {
    const { drawing, list, cursorLine } = what;
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];
    const inline: InlineDiagnostic[] = [];
    const byLine = new Map<number, Diagnostic[]>();
    for (const d of list) {
      const line = d.range.startLineNumber;
      byLine.set(line, [...(byLine.get(line) ?? []), d]);
    }
    for (const [line, onLine] of byLine) {
      const range = rangeInLine(line, 1, 1);
      if (drawing.signs) {
        const { severity } = virtualTextOf(onLine);
        // The severity's icon (`macos.css`, `.mac-severity-*`).
        decorations.push({
          range,
          options: {
            glyphMarginClassName: `devhub-sign ${severityClass(severity)}`,
          },
        });
      }
      if (
        drawing.virtualText === "all" ||
        (drawing.virtualText === "current_line" && line === cursorLine)
      ) {
        inline.push({ line, ...virtualTextOf(onLine) });
      }
    }
    const signs = drawing.signs && byLine.size > 0;
    const key = JSON.stringify([signs, decorations, inline]);
    let drawn = this.#drawn.get(editor);
    if (drawn?.key === key) return;
    if (drawn === undefined) {
      drawn = {
        key,
        decorations: editor.createDecorationsCollection(),
        inline: new InlineDiagnostics(editor),
      };
      this.#drawn.set(editor, drawn);
    }
    drawn.key = key;
    editor.updateOptions({ glyphMargin: signs });
    drawn.decorations.set(decorations);
    drawn.inline.set(inline);
  }
}

/** One line's inline diagnostic: the worst one's first line, `+N`. */
interface InlineDiagnostic {
  readonly line: number;
  readonly text: string;
  readonly severity: Diagnostic["severity"];
}

/**
 * A window's inline diagnostics, drawn over its text rather than in it
 * (`docs/design-language.md`, "Editor window"): each a chip after its
 * line's end, on one row, cut with an ellipsis at the window's right edge.
 * Text injected into the line would be wrapped with it and push its layout;
 * a chip over the view never moves the text, and the whole message is the
 * diagnostic's float's. Placed again when the view scrolls, resizes, folds
 * or its text changes.
 */
class InlineDiagnostics {
  readonly #editor: monaco.editor.ICodeEditor;
  readonly #root = document.createElement("div");
  #items: readonly InlineDiagnostic[] = [];

  constructor(editor: monaco.editor.ICodeEditor) {
    this.#editor = editor;
    this.#root.className = "devhub-diagnostic-inlines";
    editor.addOverlayWidget({
      getId: () => "devhub.diagnostics.inline",
      getDomNode: () => this.#root,
      getPosition: () => null,
    });
    const place = () => {
      this.#place();
    };
    editor.onDidScrollChange(place);
    editor.onDidLayoutChange(place);
    editor.onDidChangeModelContent(place);
    editor.onDidChangeHiddenAreas(place);
    editor.onDidChangeModel(place);
  }

  set(items: readonly InlineDiagnostic[]): void {
    this.#items = items;
    this.#place();
  }

  #place(): void {
    const editor = this.#editor;
    const model = editor.getModel();
    const layout = editor.getLayoutInfo();
    // The text's area: the chips are cut at its right edge.
    const left = layout.contentLeft;
    const width = layout.contentWidth - layout.verticalScrollbarWidth;
    Object.assign(this.#root.style, {
      left: `${String(left)}px`,
      width: `${String(Math.max(0, width))}px`,
      height: `${String(layout.height)}px`,
    });
    const chips: HTMLElement[] = [];
    for (const item of this.#items) {
      if (model === null || item.line > model.getLineCount()) continue;
      const end = editor.getScrolledVisiblePosition(lineEnd(model, item.line));
      if (end === null || end.top + end.height < 0 || end.top > layout.height)
        continue;
      const chip = document.createElement("span");
      chip.className = `devhub-diagnostic-inline ${severityClass(item.severity)}`;
      chip.textContent = item.text;
      chip.title = item.text;
      const at = end.left - left;
      Object.assign(chip.style, {
        left: `${String(at)}px`,
        // What is left of the row after the gap (`editor.css`).
        maxWidth: `calc(${String(width - at)}px - var(--space-6) - var(--space-2))`,
        top: `${String(end.top)}px`,
        height: `${String(end.height)}px`,
        lineHeight: `${String(end.height)}px`,
      });
      chips.push(chip);
    }
    this.#root.replaceChildren(...chips);
  }
}

/**
 * An extension's decorations (`editor.decorations(ns).set`) as Monaco
 * decorations: the range inked in its role's colour (`--devhub-editor-role-*`,
 * the theme's `extensionRoles`), `after` text in the UI font after it. A
 * hover is `K`'s (`ExtensionEditor.hoversAt`): Monaco's mouse hover is off.
 */
export class DecorationSync {
  readonly #drawn = new WeakMap<
    monaco.editor.ITextModel,
    { key: string; ids: string[] }
  >();

  set(model: monaco.editor.ITextModel, list: readonly Decoration[]): void {
    if (model.isDisposed()) return;
    const key = list.length === 0 ? "" : JSON.stringify(list);
    const drawn = this.#drawn.get(model) ?? { key: "", ids: [] };
    if (drawn.key === key) return;
    const ids = model.deltaDecorations(
      drawn.ids,
      list.map((one) => ({
        range: one.range,
        options: {
          inlineClassName: `devhub-role devhub-role-${one.role}`,
          stickiness:
            monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          ...(one.after === undefined
            ? {}
            : {
                after: {
                  content: one.after,
                  inlineClassName: `devhub-role-after devhub-role-${one.role}`,
                },
              }),
        },
      })),
    );
    this.#drawn.set(model, { key, ids });
  }
}
