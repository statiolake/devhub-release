/**
 * The wheel drawn before tmux has scrolled (`copyAhead.ts`, `wheelAhead`):
 * from the lines tmux sent, in the frame the wheel comes in; tmux's states
 * and pictures older than the turn passed over; its own, when it comes,
 * the picture already shown.
 *
 * The pane is 3 columns by 3 rows over a history whose line `n` reads
 * `Lnn`; the live screen is lines 20–22 (a history of 20).
 */
import { describe, expect, it } from "vitest";
import type { ControlToPage, VtFrame } from "../../../ipc/terminalControl";
import {
  applyControl,
  gridOf,
  newControlView,
  wheelAhead,
  type ControlView,
} from "./paneGrids";

const PANE = 2;
const WIDTH = 3;
const HEIGHT = 3;
const HISTORY = 20;
const line = (n: number) => `L${String(n).padStart(2, "0")}`;

const modes = {
  mouse: 0,
  sgrMouse: false,
  bracketedPaste: false,
  focusEvents: false,
  alternateScreen: false,
};

/** Rows of the lines from `first`, `count` of them. */
function rows(first: number, count: number): VtFrame {
  return {
    cols: WIDTH,
    rows: count,
    full: true,
    cursor: undefined,
    styles: [[1, { bold: true }]],
    dirty: Array.from({ length: count }, (_, y) => ({
      y,
      cells: [...line(first + y)],
      styles: new Uint32Array(WIDTH).fill(y % 2),
    })),
  };
}

/** A picture of the lines from `top`: copy mode's, or with `live` the live screen. */
function frame(top: number, live = false): ControlToPage {
  return {
    kind: "pane",
    seq: 1,
    pane: PANE,
    modes,
    ...(live ? {} : { copyTop: top }),
    frame: rows(top, HEIGHT),
  };
}

function copyMode(scroll: number, wheel?: number): ControlToPage {
  return {
    kind: "copy-mode",
    pane: PANE,
    badge: `[${String(scroll)}/${String(HISTORY)}]`,
    scroll,
    history: HISTORY,
    matches: [],
    ...(wheel === undefined ? {} : { wheel }),
    lines: {
      first: Math.max(0, HISTORY - scroll - 6),
      frame: rows(
        Math.max(0, HISTORY - scroll - 6),
        Math.min(HISTORY + HEIGHT, HISTORY - scroll + 9) -
          Math.max(0, HISTORY - scroll - 6),
      ),
    },
  };
}

/** The live screen, the lines above it, and tmux's own wheel bindings. */
function live(): ControlView {
  const view = newControlView({ foreground: 0xffffff, background: 0 });
  view.mouseBindings = {
    on: true,
    root: [],
    copy: [],
    wheel: { up: 1, down: 1, enter: true },
  };
  applyControl(view, frame(HISTORY, true));
  applyControl(view, {
    kind: "history",
    pane: PANE,
    history: HISTORY,
    lines: { first: HISTORY - 6, frame: rows(HISTORY - 6, 6) },
  });
  return view;
}

const shown = (view: ControlView) => {
  const grid = view.state.grids.get(gridOf(PANE));
  if (grid === undefined) throw new Error("no grid");
  return Array.from({ length: grid.height }, (_, y) =>
    grid.chars.slice(y * grid.width, (y + 1) * grid.width).join(""),
  );
};

describe("the wheel, drawn ahead of tmux", () => {
  it("goes into copy mode from the lines above the screen, at once", () => {
    const view = live();
    const changes = wheelAhead(view, PANE, true, 2, 1);
    expect(changes?.scrolled.get(gridOf(PANE))).toBe(-2);
    expect(shown(view)).toEqual(["L18", "L19", "L20"]);
    // In the lines' own looks.
    const grid = view.state.grids.get(gridOf(PANE));
    expect(view.state.hl.get(grid?.hls[WIDTH] ?? 0)).toEqual({ bold: true });
    expect(view.copy.get(PANE)).toMatchObject({ scroll: 2, history: HISTORY });
  });

  it("passes over what tmux says before it has the turn, and its own moves nothing", () => {
    const view = live();
    wheelAhead(view, PANE, true, 2, 1);
    // The mode as it began, before tmux's turn scrolled it.
    expect(applyControl(view, copyMode(0)).grids.size).toBe(0);
    expect(applyControl(view, frame(HISTORY)).grids.size).toBe(0);
    // Output on the live screen tmux had not yet put in copy mode.
    expect(applyControl(view, frame(HISTORY, true)).grids.size).toBe(0);
    expect(shown(view)).toEqual(["L18", "L19", "L20"]);
    // tmux has the turn: the same picture, nothing slides.
    applyControl(view, copyMode(2, 1));
    const changes = applyControl(view, frame(HISTORY - 2));
    expect(changes.scrolled.size).toBe(0);
    expect(shown(view)).toEqual(["L18", "L19", "L20"]);
    expect(view.ahead.has(PANE)).toBe(false);
  });

  it("goes on scrolling in copy mode from the lines read around the view", () => {
    const view = live();
    wheelAhead(view, PANE, true, 2, 1);
    applyControl(view, copyMode(2, 1));
    applyControl(view, frame(HISTORY - 2));
    expect(wheelAhead(view, PANE, true, 5, 2)?.scrolled.get(gridOf(PANE))).toBe(
      -5,
    );
    expect(shown(view)).toEqual(["L13", "L14", "L15"]);
    // Again before tmux has the first: drawn on from where it is.
    expect(
      wheelAhead(view, PANE, false, 3, 3)?.scrolled.get(gridOf(PANE)),
    ).toBe(3);
    expect(shown(view)).toEqual(["L16", "L17", "L18"]);
    // tmux's state after the first turn is behind the page's.
    expect(applyControl(view, copyMode(7, 2)).grids.size).toBe(0);
    expect(applyControl(view, frame(HISTORY - 7)).grids.size).toBe(0);
    applyControl(view, copyMode(4, 3));
    expect(applyControl(view, frame(HISTORY - 4)).scrolled.size).toBe(0);
    expect(shown(view)).toEqual(["L16", "L17", "L18"]);
  });

  it("slides to tmux's view when tmux did otherwise", () => {
    const view = live();
    wheelAhead(view, PANE, true, 2, 1);
    applyControl(view, copyMode(3, 1));
    expect(
      applyControl(view, frame(HISTORY - 3)).scrolled.get(gridOf(PANE)),
    ).toBe(-1);
    expect(shown(view)).toEqual(["L17", "L18", "L19"]);
  });

  it("slides back to the live screen when tmux did not go into copy mode", () => {
    const view = live();
    wheelAhead(view, PANE, true, 2, 1);
    applyControl(view, { kind: "wheel-done", pane: PANE, wheel: 1 });
    const changes = applyControl(view, frame(HISTORY, true));
    expect(changes.scrolled.get(gridOf(PANE))).toBe(2);
    expect(view.copy.has(PANE)).toBe(false);
    expect(shown(view)).toEqual(["L20", "L21", "L22"]);
  });

  it("waits for tmux where it cannot say what tmux will show", () => {
    // A line it does not have.
    expect(wheelAhead(live(), PANE, true, 7, 1)).toBe(undefined);
    // The lines above went: the screen scrolled.
    const scrolled = live();
    applyControl(scrolled, { kind: "history", pane: PANE });
    expect(wheelAhead(scrolled, PANE, true, 1, 1)).toBe(undefined);
    // A binding of the person's own.
    const own = live();
    own.mouseBindings = {
      on: true,
      root: [],
      copy: [],
      wheel: { enter: false, up: 1 },
    };
    expect(wheelAhead(own, PANE, true, 1, 1)).toBe(undefined);
    // Down out of copy mode, which tmux leaves (`copy-mode -e`).
    const down = live();
    wheelAhead(down, PANE, true, 2, 1);
    expect(wheelAhead(down, PANE, false, 2, 2)).toBe(undefined);
    // Nothing was changed by asking.
    expect(shown(live())).toEqual(["L20", "L21", "L22"]);
  });
});
