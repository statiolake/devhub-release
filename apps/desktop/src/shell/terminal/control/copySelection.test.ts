/**
 * Copy mode's selection, and DevHub's own kept in copy mode, stay on their
 * text as the mode scrolls (`docs/terminal-mode.md`, "Copy mode is tmux's"):
 * drawn on the lines they are on, wherever the picture the grid shows has
 * them, never on rows of a picture their state was not read with.
 *
 * The pane is 3 columns by 3 rows over a history whose line `n` reads
 * `Lnn`: the picture whose top is line `t` shows `t`, `t + 1`, `t + 2`.
 */
import { describe, expect, it } from "vitest";
import type { CopySpan } from "../../../ipc/terminalControl";
import {
  applyControl,
  gridOf,
  newControlView,
  pictureTop,
  setMarks,
  type ControlView,
} from "./paneGrids";
import {
  HistoryLines,
  gridRows,
  inHistory,
  selectedText,
  selectionSpans,
  type Selection,
} from "./selection";

const PANE = 2;
const WIDTH = 3;
const HEIGHT = 3;
const line = (n: number) => `L${String(n).padStart(2, "0")}`;

const modes = {
  mouse: 0,
  sgrMouse: false,
  bracketedPaste: false,
  focusEvents: false,
  alternateScreen: false,
};

/** A full frame of the lines from `top`: a copy mode's picture, or with `live` the live screen's. */
function frame(top: number, live = false) {
  return {
    kind: "pane" as const,
    seq: 1,
    pane: PANE,
    modes,
    ...(live ? {} : { copyTop: top }),
    frame: {
      cols: WIDTH,
      rows: HEIGHT,
      full: true,
      cursor: undefined,
      styles: [],
      dirty: Array.from({ length: HEIGHT }, (_, y) => ({
        y,
        cells: [...line(top + y)],
        styles: new Uint32Array(WIDTH),
      })),
    },
  };
}

/**
 * The mode's state as the pty host posts it: a line selection (`V`) of
 * history lines `from`..`to`, as tmux's `selection_start_y` and
 * `selection_end_y` have it, and the view `history - scroll` is the top of.
 */
function copy(
  scroll: number,
  history: number,
  selected?: { from: number; to: number },
) {
  return {
    kind: "copy-mode" as const,
    pane: PANE,
    badge: "",
    scroll,
    history,
    ...(selected === undefined
      ? {}
      : {
          selection: {
            start: { x: 1, y: selected.from },
            end: { x: 0, y: selected.to },
            rectangle: false,
            line: true,
          },
        }),
    matches: [] as CopySpan[],
  };
}

/** The text of each row of the pane drawn in the selection's colour. */
function drawnSelection(view: ControlView): string[] {
  const grid = view.state.grids.get(gridOf(PANE));
  if (grid === undefined) return [];
  const rows: string[] = [];
  for (let y = 0; y < grid.height; y++) {
    let text = "";
    for (let x = 0; x < grid.width; x++) {
      const cell = y * grid.width + x;
      if (view.state.hl.get(grid.hls[cell])?.background === view.selection)
        text += grid.chars[cell];
    }
    if (text !== "") rows.push(text);
  }
  return rows;
}

/** The lines of the history the grid's picture shows. */
function shown(view: ControlView): string[] {
  const grid = view.state.grids.get(gridOf(PANE));
  if (grid === undefined) return [];
  return Array.from({ length: grid.height }, (_, y) =>
    grid.chars.slice(y * grid.width, (y + 1) * grid.width).join(""),
  );
}

describe("copy mode's selection over a picture that has not come yet", () => {
  it("stays on its lines when the mode is read again before the scrolled view's frame (C-y, C-e)", () => {
    const view = newControlView({ foreground: 0xffffff, background: 0 });
    // Line 13 selected (`V`), the view 5 lines up a history of 17.
    applyControl(view, copy(5, 17, { from: 13, to: 13 }));
    applyControl(view, frame(12));
    expect(drawnSelection(view)).toEqual(["L13"]);
    // C-y: a line up. The frame of the new view is held (the page has not
    // acknowledged the last ones); the state comes at once, and then again
    // (a second read: the cursor's column, a key's own re-read).
    applyControl(view, copy(6, 17, { from: 13, to: 13 }));
    expect(drawnSelection(view)).toEqual(["L13"]);
    applyControl(view, copy(6, 17, { from: 13, to: 13 }));
    // On the old picture, line 13 is still its second row, not its third.
    expect(shown(view)).toEqual(["L12", "L13", "L14"]);
    expect(drawnSelection(view)).toEqual(["L13"]);
    // DevHub's own marks redrawn meanwhile (a hovered link) do not move it.
    setMarks(view, PANE, {
      selection: [],
      underline: [{ y: 0, x0: 0, x1: 1 }],
    });
    expect(drawnSelection(view)).toEqual(["L13"]);
    // The new view's picture: the same line, a row lower.
    applyControl(view, frame(11));
    expect(shown(view)).toEqual(["L11", "L12", "L13"]);
    expect(drawnSelection(view)).toEqual(["L13"]);
    // C-e twice (the frames held again), then C-d's half page.
    applyControl(view, copy(5, 17, { from: 13, to: 13 }));
    applyControl(view, copy(4, 17, { from: 13, to: 13 }));
    applyControl(view, copy(4, 17, { from: 13, to: 13 }));
    expect(drawnSelection(view)).toEqual(["L13"]);
    applyControl(view, frame(13));
    expect(drawnSelection(view)).toEqual(["L13"]);
    applyControl(view, copy(3, 17, { from: 13, to: 14 }));
    expect(drawnSelection(view)).toEqual(["L13", "L14"]);
    applyControl(view, frame(14));
    expect(drawnSelection(view)).toEqual(["L14"]);
  });

  /**
   * Every interleaving of the states a scroll posts with the frames that
   * lag them: the wheel and C-u / C-d (several lines a state), a drag held
   * past the edge (a line every 50 ms, the selection growing with it), and
   * output arriving (the history and the scroll growing together). After
   * every message, the rows drawn selected are exactly the rows of the
   * picture shown whose lines the newest state selects.
   */
  it("is drawn on the lines the newest state selects, whatever frame is shown", () => {
    const cases: {
      name: string;
      states: { scroll: number; history: number; from: number; to: number }[];
    }[] = [
      {
        name: "the wheel and C-u / C-d",
        states: [0, 3, 6, 9, 4, 1, 5].map((scroll) => ({
          scroll,
          history: 17,
          from: 12,
          to: 14,
        })),
      },
      {
        name: "a drag held past the top edge, a line a repeat",
        states: [0, 1, 2, 3, 4, 5, 6].map((up) => ({
          scroll: up,
          history: 17,
          from: 17 - up,
          to: 18,
        })),
      },
      {
        name: "output arriving while the mode is open",
        states: [0, 1, 2, 3, 4].map((grown) => ({
          scroll: 2 + grown,
          history: 17 + grown,
          from: 15,
          to: 16,
        })),
      },
    ];
    for (const { name, states } of cases) {
      // Each state's frame arrives `lag` states later (or not at all).
      for (let lag = 0; lag <= states.length; lag++) {
        const view = newControlView({ foreground: 0xffffff, background: 0 });
        const messages: (ReturnType<typeof copy> | ReturnType<typeof frame>)[] =
          [];
        states.forEach((state, i) => {
          messages.push(copy(state.scroll, state.history, state));
          // A state read twice before its frame: the case that drew at once.
          messages.push(copy(state.scroll, state.history, state));
          const late = states[i - lag];
          if (late !== undefined)
            messages.push(frame(late.history - late.scroll));
        });
        let newest: (typeof states)[number] | undefined = states[0];
        for (const message of messages) {
          applyControl(view, message);
          if (message.kind === "copy-mode")
            newest = states.find(
              (s) =>
                s.scroll === message.scroll && s.history === message.history,
            );
          if (newest === undefined || !view.state.grids.has(gridOf(PANE)))
            continue;
          const { from, to } = newest;
          const expected = shown(view).filter((text) => {
            const n = Number(text.slice(1));
            return n >= from && n <= to;
          });
          expect(drawnSelection(view), `${name}, lag ${String(lag)}`).toEqual(
            expected,
          );
        }
      }
    }
  });
});

describe("DevHub's selection when the pane goes into copy mode", () => {
  it("is put on the history's lines, and stays on its text as the mode scrolls", () => {
    const view = newControlView({ foreground: 0xffffff, background: 0 });
    // The live screen: the foot of a history of 17, lines 17-19.
    applyControl(view, frame(17, true));
    const rows = () =>
      gridRows(
        view.state.grids.get(gridOf(PANE)) ?? {
          width: 0,
          height: 0,
          chars: [],
        },
        undefined,
      );
    // A drag over a shell: DevHub's, rows 1-2 of the screen (L18, L19).
    const live: Selection = {
      pane: PANE,
      anchor: { x: 0, y: 1 },
      head: { x: 3, y: 2 },
      unit: "cell",
    };
    expect(selectedText(live, rows())).toBe("L18\nL19");
    // The wheel: into copy mode, a line up; its picture not in yet.
    applyControl(view, copy(1, 17));
    expect(pictureTop(view, PANE)).toBe(17);
    const kept = inHistory(live, pictureTop(view, PANE) ?? 0);
    expect(kept).toMatchObject({
      anchor: { x: 0, y: 18 },
      head: { x: 3, y: 19 },
      lines: true,
    });
    const lines = new HistoryLines();
    lines.take(rows(), 17);
    const draw = () =>
      setMarks(view, PANE, {
        selection: selectionSpans(kept, lines.rows(17 + HEIGHT)),
        underline: [],
        lines: true,
      });
    draw();
    // Still on the live picture: the same rows.
    expect(drawnSelection(view)).toEqual(["L18", "L19"]);
    // The mode's picture, a line up: the same text, a row lower.
    applyControl(view, frame(16));
    lines.take(rows(), 16);
    expect(drawnSelection(view)).toEqual(["L18"]);
    // Scrolled on until it is off the picture: drawn nowhere, and its text
    // is still what was selected.
    applyControl(view, copy(5, 17));
    applyControl(view, frame(12));
    lines.take(rows(), 12);
    expect(drawnSelection(view)).toEqual([]);
    expect(selectedText(kept, lines.rows(17 + HEIGHT))).toBe("L18\nL19");
    // And back.
    applyControl(view, copy(1, 17));
    applyControl(view, frame(16));
    expect(drawnSelection(view)).toEqual(["L18"]);
  });

  it("a selection made in copy mode is on the history's lines from the start", () => {
    expect(
      inHistory(
        {
          pane: PANE,
          anchor: { x: 0, y: 0 },
          head: { x: 1, y: 1 },
          unit: "word",
          lines: true,
        },
        40,
      ),
    ).toMatchObject({ anchor: { y: 0 }, head: { y: 1 } });
  });
});
