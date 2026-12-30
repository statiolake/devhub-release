/**
 * The mouse, reported to the engine: `docs/editor.md` "Paste and the mouse",
 * "The mouse".
 */

import { beforeGrapheme } from "../core/targets";
import type { Lines } from "../core/buffer";
import { normalise } from "../core/cursors";
import type { CursorPlace, CursorPlaces, MouseUnit } from "../core/types";
import { comparePos, selects, placesOf } from "../core/types";
import { selectionsToPlaces } from "./buffer";
import type { monaco } from "./load";

export function mouseToPlaces(
  lines: Lines,
  selections: readonly monaco.ISelection[],
): CursorPlaces {
  const places = selectionsToPlaces(selections);
  const cursors = places.cursors.map((c): CursorPlace => {
    const order = comparePos(c.head, c.anchor);
    if (order > 0)
      return { head: beforeGrapheme(lines, c.head), anchor: c.anchor };
    if (order < 0)
      return { head: c.head, anchor: beforeGrapheme(lines, c.anchor) };
    return c;
  });
  // Moving an end back can make heads meet: merged as the engine merges.
  const selecting = cursors.some(selects);
  const set = normalise(
    {
      cursors: cursors.map((c) => ({ ...c, wantX: 0 })),
      primary: places.primary,
    },
    selecting ? "visual" : "normal",
  );
  return placesOf(set);
}

export function listenMouse(
  editor: monaco.editor.ICodeEditor,
  lines: Lines,
  report: (places: CursorPlaces, unit: MouseUnit) => void,
): monaco.IDisposable {
  // The press's click count (Monaco's, which it writes into the event's
  // `detail`): 3 or more selects lines. Monaco tells the press after it
  // has made its selection, so a triple-click's line is reported again
  // here as one; the drag that follows it is reported in lines too.
  let clicks = 1;
  const down = editor.onMouseDown((e) => {
    clicks = e.event.detail;
    if (clicks < 3 || !e.event.leftButton) return;
    const selections = editor.getSelections();
    if (selections && selections.length > 0)
      report(mouseToPlaces(lines, selections), "line");
  });
  const changed = editor.onDidChangeCursorSelection((e) => {
    if (e.source !== "mouse") return;
    report(
      mouseToPlaces(lines, [e.selection, ...e.secondarySelections]),
      clicks >= 3 ? "line" : "char",
    );
  });
  return {
    dispose: () => {
      down.dispose();
      changed.dispose();
    },
  };
}
