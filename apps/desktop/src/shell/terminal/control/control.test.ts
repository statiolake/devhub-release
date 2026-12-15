import { describe, expect, it } from "vitest";
import { sgrMouse, tmuxKey, type KeyLike } from "./controlKeys";
import {
  applyView,
  GRID,
  hlOf,
  newTerminalView,
  terminalBoxes,
} from "./terminalView";

const key = (k: string, code = "", mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe("keys by name", () => {
  it("names characters, named keys and their modifiers", () => {
    expect(tmuxKey(key("a", "KeyA"), false)).toBe("a");
    expect(tmuxKey(key(";", "Semicolon"), false)).toBe(";");
    expect(tmuxKey(key(" ", "Space"), false)).toBe("Space");
    expect(tmuxKey(key("q", "KeyQ", { ctrlKey: true }), false)).toBe("C-q");
    expect(
      tmuxKey(key("Q", "KeyQ", { ctrlKey: true, shiftKey: true }), false),
    ).toBe("C-q");
    expect(tmuxKey(key("Enter"), false)).toBe("Enter");
    expect(tmuxKey(key("Backspace"), false)).toBe("BSpace");
    expect(tmuxKey(key("Tab", "Tab", { shiftKey: true }), false)).toBe("BTab");
    expect(tmuxKey(key("ArrowUp", "ArrowUp", { shiftKey: true }), false)).toBe(
      "S-Up",
    );
    expect(tmuxKey(key("PageDown"), false)).toBe("NPage");
    expect(tmuxKey(key("F5"), false)).toBe("F5");
  });

  it("makes Option Meta only when it is, by the physical key", () => {
    expect(tmuxKey(key("≈", "KeyX", { altKey: true }), true)).toBe("M-x");
    expect(tmuxKey(key("≈", "KeyX", { altKey: true }), false)).toBe("≈");
    expect(tmuxKey(key("ArrowUp", "ArrowUp", { altKey: true }), true)).toBe(
      "M-Up",
    );
  });

  it("leaves Cmd chords, bare modifiers and an IME's keys alone", () => {
    expect(tmuxKey(key("v", "KeyV", { metaKey: true }), false)).toBeUndefined();
    expect(tmuxKey(key("Shift", "ShiftLeft"), false)).toBeUndefined();
    expect(tmuxKey(key("Process"), false)).toBeUndefined();
  });

  it("reports the mouse in SGR", () => {
    expect(dec(sgrMouse(0, 4, 2, false))).toBe("\x1b[<0;5;3M");
    expect(dec(sgrMouse(64, 0, 0, true))).toBe("\x1b[<64;1;1m");
  });
});

describe("the terminal as the painter's grid", () => {
  const modes = {
    mouse: 0,
    sgrMouse: false,
    bracketedPaste: false,
    focusEvents: false,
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

  it("fills the surface with its one grid, from its first cell", () => {
    const view = newTerminalView({ foreground: 0xffffff, background: 0 });
    applyView(view, { kind: "layout", cols: 10, rows: 5 });
    expect(terminalBoxes(view)).toEqual([]);
    applyView(view, { kind: "pane", seq: 1, modes, frame: frame(["h", "i"]) });
    expect(
      terminalBoxes(view).map((b) => [b.col, b.row, b.width, b.height]),
    ).toEqual([[0, 0, 10, 5]]);
    const grid = view.state.grids.get(GRID);
    expect(grid?.chars.slice(0, 2)).toEqual(["h", "i"]);
    expect(view.state.hl.get(grid?.hls[0] ?? 0)).toEqual({
      foreground: 0xff0000,
      bold: true,
    });
    expect(view.cursor).toMatchObject({ x: 2, y: 0 });
    expect(view.modes).toEqual(modes);
  });

  it("glides a frame its view moved in, and not one output moved", () => {
    const view = newTerminalView({ foreground: 0xffffff, background: 0 });
    applyView(view, { kind: "layout", cols: 10, rows: 5 });
    const moved = applyView(view, {
      kind: "pane",
      seq: 1,
      modes,
      frame: { ...frame(["u", "p"]), scrolled: -3 },
    });
    expect([...moved.scrolled]).toEqual([[GRID, -3]]);
    const written = applyView(view, {
      kind: "pane",
      seq: 2,
      modes,
      frame: frame(["o", "k"]),
    });
    expect(written.scrolled.size).toBe(0);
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
