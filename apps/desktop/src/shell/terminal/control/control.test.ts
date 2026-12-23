import { describe, expect, it } from "vitest";
import { BELOW_ROWS } from "../../../ipc/terminalControl";
import { terminalKey, type KeyLike } from "./controlKeys";
import { applyView, hlOf, newTerminalView } from "./terminalView";

/** The colours of a view's marks, each its own. */
const COLORS = {
  foreground: 0xffffff,
  background: 0,
  selection: 1,
  found: 2,
  current: 3,
  currentText: 4,
};

const key = (k: string, code = "", mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe("keys by name", () => {
  it("names characters, named keys and their modifiers", () => {
    expect(terminalKey(key("a", "KeyA"), false)).toBe("a");
    expect(terminalKey(key(";", "Semicolon"), false)).toBe(";");
    expect(terminalKey(key(" ", "Space"), false)).toBe(" ");
    expect(terminalKey(key("q", "KeyQ", { ctrlKey: true }), false)).toBe(
      "<C-q>",
    );
    expect(
      terminalKey(key("Q", "KeyQ", { ctrlKey: true, shiftKey: true }), false),
    ).toBe("<C-q>");
    expect(terminalKey(key("Enter"), false)).toBe("<CR>");
    expect(terminalKey(key("Backspace"), false)).toBe("<BS>");
    expect(terminalKey(key("Tab", "Tab", { shiftKey: true }), false)).toBe(
      "<S-Tab>",
    );
    expect(
      terminalKey(key("ArrowUp", "ArrowUp", { shiftKey: true }), false),
    ).toBe("<S-Up>");
    expect(terminalKey(key("PageDown"), false)).toBe("<PageDown>");
    expect(terminalKey(key("F5"), false)).toBe("<F5>");
  });

  it("makes Option Meta only when it is, by the physical key", () => {
    expect(terminalKey(key("≈", "KeyX", { altKey: true }), true)).toBe("<M-x>");
    expect(terminalKey(key("≈", "KeyX", { altKey: true }), false)).toBe("≈");
    expect(terminalKey(key("ArrowUp", "ArrowUp", { altKey: true }), true)).toBe(
      "<M-Up>",
    );
  });

  it("says Option on a key that types nothing, Meta or not", () => {
    for (const meta of [true, false])
      expect(
        terminalKey(key("ArrowUp", "ArrowUp", { altKey: true }), meta),
      ).toBe("<M-Up>");
  });

  it("leaves Cmd chords, bare modifiers and an IME's keys alone", () => {
    expect(
      terminalKey(key("v", "KeyV", { metaKey: true }), false),
    ).toBeUndefined();
    expect(terminalKey(key("Shift", "ShiftLeft"), false)).toBeUndefined();
    expect(terminalKey(key("Process"), false)).toBeUndefined();
  });
});

describe("the terminal as the painter's grid", () => {
  const modes = {
    mouse: false,
    alternateScreen: false,
  };
  const frame = (cells: string[], style = 1) => ({
    cols: 10,
    rows: 5,
    full: true,
    dirty: [
      {
        y: 0,
        cells: [...cells, ...Array<string>(10 - cells.length).fill(" ")],
        styles: new Uint32Array(10)
          .fill(0)
          .map((_, x) => (x < cells.length ? style : 0)),
      },
    ],
    cursor: { x: 2, y: 0, visible: true, blinking: false, shape: 1 },
    styles: [[style, { fg: 0xff0000, bold: true }]] as [
      number,
      { fg: number; bold: boolean },
    ][],
  });

  it("folds a frame into its grid, which it has none of before", () => {
    const view = newTerminalView({
      ...COLORS,
    });
    applyView(view, { kind: "layout", cols: 10, rows: 5 });
    expect(view.state.grid).toBeUndefined();
    applyView(view, { kind: "pane", seq: 1, modes, frame: frame(["h", "i"]) });
    const { grid } = view.state;
    expect(grid?.width).toBe(10);
    expect(grid?.chars.slice(0, 2)).toEqual(["h", "i"]);
    expect(view.state.hl.get(grid?.hls[0] ?? 0)).toEqual({
      foreground: 0xff0000,
      bold: true,
    });
    expect(view.cursor).toMatchObject({ x: 2, y: 0 });
    expect(view.modes).toEqual(modes);
  });

  it("glides a frame its view moved in, and not one output moved", () => {
    const view = newTerminalView({
      ...COLORS,
    });
    applyView(view, { kind: "layout", cols: 10, rows: 5 });
    const moved = applyView(view, {
      kind: "pane",
      seq: 1,
      modes,
      frame: { ...frame(["u", "p"]), scrolled: -3 },
    });
    expect(moved.scrolled).toBe(-3);
    const written = applyView(view, {
      kind: "pane",
      seq: 2,
      modes,
      frame: frame(["o", "k"]),
    });
    expect(written.scrolled).toBe(0);
  });

  it("holds the rows under the screen beneath it while the view is scrolled back, and none at the bottom", () => {
    const view = newTerminalView({
      ...COLORS,
    });
    applyView(view, { kind: "layout", cols: 10, rows: 5 });
    const under = {
      y: 5,
      cells: ["u", ...Array<string>(9).fill(" ")],
      styles: new Uint32Array(10),
    };
    applyView(view, {
      kind: "pane",
      seq: 1,
      modes,
      frame: { ...frame(["u", "p"]), back: 3, below: [under] },
    });
    const { grid } = view.state;
    expect(grid?.height).toBe(5 + BELOW_ROWS);
    expect(grid?.chars[5 * 10]).toBe("u");
    expect(view).toMatchObject({ rows: 5, below: 1 });
    applyView(view, {
      kind: "pane",
      seq: 2,
      modes,
      frame: { ...frame(["o", "k"]), back: 0 },
    });
    expect(grid?.chars[5 * 10]).toBe(" ");
    expect(view).toMatchObject({ below: 0 });
  });

  it("draws faint ink half way to its ground and hidden ink as the ground", () => {
    const defaults = { foreground: 0xffffff, background: 0x000000 };
    expect(hlOf({ faint: true }, defaults).foreground).toBe(0x808080);
    expect(hlOf({ invisible: true, bg: 0x123456 }, defaults).foreground).toBe(
      0x123456,
    );
    expect(hlOf({ underline: 3 }, defaults)).toEqual({ undercurl: true });
  });
});
