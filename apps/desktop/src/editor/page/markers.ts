/**
 * A buffer's diagnostics drawn in the theme's roles, as `editor.diagnostics.*`
 * asks (`docs/editor-extensions.md` "Diagnostics on screen"): the
 * underline as Monaco markers (one set per model), the signs and the
 * virtual text as each window's decorations.
 */

import type { EditorDecorationWire } from "../../ipc/extensionBroker";
import { SEVERITY_RANK, type Diagnostic } from "../core/languageFeatures";
import type { DiagnosticDrawing } from "../core/options/diagnosticopt";
import { monaco } from "../monaco/load";

/** A diagnostic as Monaco's marker: the squiggle takes the theme's role for its severity. */
export function markerOf(d: Diagnostic): monaco.editor.IMarkerData {
  return {
    startLineNumber: d.range.startLineNumber,
    startColumn: d.range.startColumn,
    endLineNumber: d.range.endLineNumber,
    endColumn: d.range.endColumn,
    severity: {
      error: monaco.MarkerSeverity.Error,
      warning: monaco.MarkerSeverity.Warning,
      info: monaco.MarkerSeverity.Info,
      hint: monaco.MarkerSeverity.Hint,
    }[d.severity],
    message: d.message,
    ...(d.source === undefined ? {} : { source: d.source }),
    ...(d.code === undefined ? {} : { code: d.code }),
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
 * One line's virtual text: a `■` per diagnostic starting on it, then the
 * first line of the worst one's message (the first of the worst, in the
 * sorted order), in that one's role.
 */
export function virtualTextOf(onLine: readonly Diagnostic[]): {
  readonly text: string;
  readonly severity: Diagnostic["severity"];
} {
  const worst = onLine.reduce((a, b) =>
    SEVERITY_RANK[b.severity] < SEVERITY_RANK[a.severity] ? b : a,
  );
  return {
    text: `${"■".repeat(onLine.length)} ${worst.message.split("\n")[0]}`,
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
    }
  >();

  set(editor: monaco.editor.ICodeEditor, what: WindowDiagnosticsDrawing): void {
    const { drawing, list, cursorLine } = what;
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];
    const byLine = new Map<number, Diagnostic[]>();
    for (const d of list) {
      const line = d.range.startLineNumber;
      byLine.set(line, [...(byLine.get(line) ?? []), d]);
    }
    for (const [line, onLine] of byLine) {
      const range = {
        startLineNumber: line,
        startColumn: 1,
        endLineNumber: line,
        endColumn: 1,
      };
      if (drawing.signs) {
        const { severity } = virtualTextOf(onLine);
        // The letter is the class's (`editor.css`, `.devhub-sign-*`).
        decorations.push({
          range,
          options: {
            glyphMarginClassName: `devhub-sign devhub-sign-${severity} devhub-role-${severity}`,
          },
        });
      }
      if (
        drawing.virtualText === "all" ||
        (drawing.virtualText === "current_line" && line === cursorLine)
      ) {
        const { text, severity } = virtualTextOf(onLine);
        decorations.push({
          range: {
            ...range,
            startColumn: Number.MAX_SAFE_INTEGER,
            endColumn: Number.MAX_SAFE_INTEGER,
          },
          options: {
            after: {
              content: text,
              inlineClassName: `devhub-role-after devhub-role-${severity}`,
            },
            showIfCollapsed: true,
          },
        });
      }
    }
    const signs = drawing.signs && byLine.size > 0;
    const key = JSON.stringify([signs, decorations]);
    let drawn = this.#drawn.get(editor);
    if (drawn?.key === key) return;
    if (drawn === undefined) {
      drawn = { key, decorations: editor.createDecorationsCollection() };
      this.#drawn.set(editor, drawn);
    }
    drawn.key = key;
    editor.updateOptions({ glyphMargin: signs });
    drawn.decorations.set(decorations);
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

  set(
    model: monaco.editor.ITextModel,
    list: readonly EditorDecorationWire[],
  ): void {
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
