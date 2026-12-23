// @vitest-environment jsdom

/**
 * The terminal's preedit, where it is drawn and where the textarea is: a
 * Japanese IME's auto-commit starts the next preedit before the program has
 * echoed the commit, and that preedit goes after the committed text.
 */

import { describe, expect, it } from "vitest";
import {
  advance,
  anchorCell,
  committed,
  cursorSeen,
  NO_ANCHOR,
  PREDICTION_TTL_MS,
  TerminalPreedit,
  type CursorCell,
} from "./preedit";
import { charCells } from "../../../model/terminalCells";

const CELL = { width: 10, height: 20 };
const FONT = "13px Mono";
/** The font's own advances: off the grid's cells, as a real font's are. */
const natural = (text: string) =>
  [...text].reduce((w, ch) => w + (charCells(ch) === 2 ? 13 : 6), 0);

function cursor(x: number, y: number, cols = 80, rows = 24): CursorCell {
  return { x, y, cols, rows };
}

function harness() {
  const input = document.createElement("textarea");
  const canvas = document.createElement("canvas");
  const sent: string[] = [];
  let takes = true;
  const timers: { at: number; run: () => void }[] = [];
  let now = 1000;
  const preedit = new TerminalPreedit({
    input,
    canvas,
    cell: () => CELL,
    paint: () => undefined,
    font: () => FONT,
    measure: (text, font) => (font === FONT ? natural(text) : undefined),
    send: (text) => takes && sent.push(text) > 0,
    now: () => now,
    later: (run, ms) => timers.push({ at: now + ms, run }),
  });
  const px = (cellX: number, cellY: number) => ({
    left: `${String(cellX * CELL.width)}px`,
    top: `${String(cellY * CELL.height)}px`,
  });
  return {
    input,
    canvas,
    sent,
    /** Whether what is committed is taken (`ViewPort.send`). */
    take(on: boolean) {
      takes = on;
    },
    preedit,
    px,
    at: () => ({ left: canvas.style.left, top: canvas.style.top }),
    textarea: () => ({ left: input.style.left, top: input.style.top }),
    /**
     * Where the textarea lays out its `k`th character, as Chromium reports
     * it to macOS (`firstRectForCharacterRange`): its left edge, the
     * natural widths before it and the spacing after each.
     */
    charLeft(k: number) {
      const before = [...input.value].slice(0, k).join("");
      return (
        parseFloat(input.style.left) +
        natural(before) +
        k * parseFloat(input.style.letterSpacing)
      );
    },
    wait(ms: number) {
      now += ms;
      for (const t of timers.splice(0)) {
        if (t.at <= now) t.run();
        else timers.push(t);
      }
    },
  };
}

describe("the preedit after an IME's auto-commit", () => {
  it("starts after the committed text, before the echo", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    // 変換 left unconfirmed, the next key: the IME commits 日本語 and the
    // next composition starts in the same tick.
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionupdate", data: "にほんご" });
    h.preedit.event({ type: "compositionupdate", data: "日本語" });
    expect(h.at()).toEqual(h.px(4, 3));
    h.preedit.event({ type: "compositionend", data: "日本語" });
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionupdate", data: "を" });
    expect(h.sent).toEqual(["日本語"]);
    // Six cells on: where the program will put the cursor.
    expect(h.at()).toEqual(h.px(10, 3));
    expect(h.textarea()).toEqual(h.px(10, 3));
    // Frames come in that have not echoed it yet: it stays.
    h.preedit.cursorSeen(cursor(4, 3));
    h.preedit.cursorSeen(cursor(7, 3));
    expect(h.at()).toEqual(h.px(10, 3));
    // The echo.
    h.wait(30);
    h.preedit.cursorSeen(cursor(10, 3));
    expect(h.at()).toEqual(h.px(10, 3));
    expect(h.preedit.anchor.pending).toEqual([]);
    // And after it, the preedit follows the program's cursor.
    h.preedit.cursorSeen(cursor(12, 3));
    expect(h.at()).toEqual(h.px(12, 3));
    expect(h.textarea()).toEqual(h.px(12, 3));
  });

  it("stays at the program's cursor when the commit was not taken", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    h.take(false);
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionend", data: "日本語" });
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionupdate", data: "を" });
    expect(h.sent).toEqual([]);
    expect(h.preedit.anchor.pending).toEqual([]);
    expect(h.at()).toEqual(h.px(4, 3));
  });

  it("puts commits after commits while their echoes are on the way", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(0, 0));
    for (const word of ["今日は", "いい", "天気"]) {
      h.preedit.event({ type: "compositionstart" });
      h.preedit.event({ type: "compositionupdate", data: word });
      h.preedit.event({ type: "compositionend", data: word });
    }
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionupdate", data: "だ" });
    expect(h.at()).toEqual(h.px(14, 0));
    // The first echo: the rest are still after it, never before.
    h.preedit.cursorSeen(cursor(6, 0));
    expect(h.at()).toEqual(h.px(14, 0));
    h.preedit.cursorSeen(cursor(14, 0));
    expect(h.at()).toEqual(h.px(14, 0));
    expect(h.preedit.anchor.pending).toEqual([]);
  });

  it("takes the program's cursor when it went elsewhere", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionend", data: "日本" });
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionupdate", data: "語" });
    expect(h.at()).toEqual(h.px(8, 3));
    // A TUI that wraps its input box itself put it on the next line.
    h.preedit.cursorSeen(cursor(2, 4));
    expect(h.at()).toEqual(h.px(2, 4));
  });

  it("drops a prediction no echo confirmed", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionend", data: "日本" });
    expect(h.textarea()).toEqual(h.px(8, 3));
    h.wait(PREDICTION_TTL_MS);
    expect(h.textarea()).toEqual(h.px(4, 3));
  });

  it("drops the prediction when a key goes to the program", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionend", data: "日本" });
    h.preedit.keySent();
    h.preedit.cursorSeen(cursor(4, 3));
    expect(h.textarea()).toEqual(h.px(4, 3));
  });
});

describe("a single composition", () => {
  it("is drawn at the cursor, the textarea after it, and follows the cursor", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    expect(h.textarea()).toEqual(h.px(4, 3));
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({ type: "compositionupdate", data: "かんじ" });
    expect(h.canvas.hidden).toBe(false);
    expect(h.at()).toEqual(h.px(4, 3));
    expect(h.textarea()).toEqual(h.px(4, 3));
    // Backspace in the IME: the preedit shrinks, the candidates follow.
    h.preedit.event({ type: "compositionupdate", data: "かん" });
    expect(h.textarea()).toEqual(h.px(4, 3));
    // A program that redraws moves it while composing.
    h.preedit.cursorSeen(cursor(5, 3));
    expect(h.at()).toEqual(h.px(5, 3));
    expect(h.textarea()).toEqual(h.px(5, 3));
    // Cancelled: nothing sent, nothing predicted.
    h.preedit.event({ type: "compositionupdate", data: "" });
    h.preedit.event({ type: "compositionend", data: "" });
    expect(h.sent).toEqual([]);
    expect(h.canvas.hidden).toBe(true);
    expect(h.textarea()).toEqual(h.px(5, 3));
  });

  it("sends a macOS commit once, its input events interleaved", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(0, 0));
    h.preedit.event({ type: "compositionstart" });
    h.preedit.event({
      type: "input",
      inputType: "insertCompositionText",
      data: "あ",
      isComposing: true,
    });
    h.preedit.event({ type: "compositionupdate", data: "あ" });
    h.preedit.event({ type: "compositionend", data: "あ" });
    h.preedit.event({
      type: "input",
      inputType: "insertFromComposition",
      data: "あ",
      isComposing: false,
    });
    expect(h.sent).toEqual(["あ"]);
    expect(h.preedit.anchor.pending).toHaveLength(1);
  });
});

describe("the cursor after a commit", () => {
  it("advances two cells for a wide character, one for a narrow one", () => {
    expect(advance(cursor(0, 0), "aあ")).toMatchObject({ x: 3, y: 0 });
  });

  it("wraps at the screen's edge, a wide character that does not fit whole", () => {
    expect(advance(cursor(77, 0, 80), "あい")).toMatchObject({ x: 2, y: 1 });
    expect(advance(cursor(76, 0, 80), "あい")).toMatchObject({ x: 0, y: 1 });
    expect(advance(cursor(78, 0, 80), "ab")).toMatchObject({ x: 0, y: 1 });
  });

  it("stays on the last row, where the screen scrolls", () => {
    expect(advance(cursor(79, 23, 80, 24), "あ")).toMatchObject({
      x: 2,
      y: 23,
    });
  });

  it("is the cursor itself with nothing pending", () => {
    const seen = cursorSeen(committed(NO_ANCHOR, "あ", 0), cursor(3, 3), 0);
    expect(anchorCell(seen)).toEqual(cursor(3, 3));
  });
});

describe("the textarea the IME's candidates open at", () => {
  /** The textarea as the browser holds it while composing. */
  function compose(h: ReturnType<typeof harness>, data: string) {
    h.input.value = data;
    h.input.setSelectionRange(data.length, data.length);
    h.preedit.event({ type: "compositionupdate", data });
  }

  it("is on the predicted anchor at every step of an auto-commit, before any frame", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    h.preedit.event({ type: "compositionstart" });
    compose(h, "にほんご");
    compose(h, "日本語");
    // The next key: compositionend, compositionstart, compositionupdate in
    // one task, nothing painted in between.
    h.preedit.event({ type: "compositionend", data: "日本語" });
    expect(h.textarea()).toEqual(h.px(10, 3));
    // Emptied: its caret at offset 0, on the anchor.
    expect(h.input.value).toBe("");
    expect(h.input.selectionStart).toBe(0);
    expect(h.input.style.letterSpacing).toBe("0px");
    h.preedit.event({ type: "compositionstart" });
    expect(h.textarea()).toEqual(h.px(10, 3));
    compose(h, "を");
    expect(h.textarea()).toEqual(h.px(10, 3));
    expect(h.charLeft(0)).toBe(10 * CELL.width);
  });

  it("lays each character, and the caret, on the preedit's cells", () => {
    const h = harness();
    h.preedit.cursorSeen(cursor(4, 3));
    h.preedit.event({ type: "compositionstart" });
    compose(h, "今日はいい天気");
    // Each character at its cell: a clause's rect is the clause drawn.
    [0, 1, 2, 3, 4, 5, 6].forEach((k) => {
      expect(h.charLeft(k)).toBeCloseTo((4 + 2 * k) * CELL.width);
    });
    // The caret after the last.
    expect(h.charLeft(7)).toBeCloseTo((4 + 14) * CELL.width);
    // On the preedit's row, a row high, on one line that does not wrap.
    expect(h.input.style.top).toBe(h.px(4, 3).top);
    expect(h.input.style.height).toBe(`${String(CELL.height)}px`);
    expect(h.input.style.lineHeight).toBe(`${String(CELL.height)}px`);
    expect(h.input.style.whiteSpace).toBe("pre");
    expect(parseFloat(h.input.style.width)).toBeGreaterThan(14 * CELL.width);
    // Backspace in the IME: the spacing is the shorter text's.
    compose(h, "今日はいい天");
    expect(h.charLeft(6)).toBeCloseTo((4 + 12) * CELL.width);
  });
});
