/**
 * The mouse, reported to the engine (`docs/editor.md` "Paste and the
 * mouse"). The mouse is Monaco's: a click, a drag and an Alt+click
 * (`multiCursorModifier: "alt"`) change Monaco's selections, and every such
 * change (`onDidChangeCursorSelection`, source `"mouse"`) goes to
 * `Engine.handleViewCursors`, which clamps it by the caret rule; a
 * selection made in normal mode enters visual mode, a click in visual mode
 * leaves it. Selections Monaco makes for any other reason (the engine's own
 * `setSelections`, typing, an undo) are not reported.
 *
 * Monaco's selection ends are exclusive and the engine's inclusive, so the
 * end a selection reaches is moved back one grapheme
 * (`view.ts` moves it forward again to show it). A drag over one grapheme
 * therefore reaches the engine as a caret, and stays in normal mode until
 * it covers two.
 *
 * A triple-click (and a drag that follows it) selects whole lines, so it
 * is reported as such and the engine enters visual line mode, as Vim's
 * mouse does (`:help double-click`).
 */

import { beforeGrapheme } from "../core/targets";
import type { Lines } from "../core/buffer";
import { normalise } from "../core/cursors";
import type { CursorPlace, CursorPlaces, MouseUnit } from "../core/types";
import { comparePos, placesOf } from "../core/types";
import { selectionsToPlaces } from "./buffer";
import type { monaco } from "./load";

/** Monaco's selections (exclusive ends, the primary first) as the engine's places. */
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
  const selects = cursors.some((c) => comparePos(c.head, c.anchor) !== 0);
  const set = normalise(
    {
      cursors: cursors.map((c) => ({ ...c, wantX: 0 })),
      primary: places.primary,
    },
    selects ? "visual" : "normal",
  );
  return placesOf(set);
}

/** Report every selection the mouse makes; the result stops listening. */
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
