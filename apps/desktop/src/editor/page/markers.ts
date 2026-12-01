/**
 * A buffer's diagnostics drawn as Monaco markers in the theme's roles
 * (`docs/editor-extensions.md` "Features, keys and how each is drawn").
 */

import type { Diagnostic } from "../core/languageFeatures";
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
