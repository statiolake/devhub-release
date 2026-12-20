/**
 * The registers (`docs/editor.md` "Registers"). Ported from devhubVim's
 * `vimEngine.test.ts`: "system clipboard register" and the register parts
 * of "dd yy p P" (and "numbered registers shift; small deletes go to "-",
 * ""0 keeps the last yank; "_ writes nothing", "A-Z append"). `y` and `p`
 * are O1's and A2's: stand-ins under their ids here.
 */

import { describe, expect, it } from "vitest";
import { defineAction, defineOperator } from "./registry";
import { Clipboard, RegisterStore, valueText } from "./registers";
import { targetText } from "./targets";
import { vim as harness } from "./testing/vim";
import type { RegisterValue } from "./types";

const char = (...values: string[][]): RegisterValue => ({
  type: "char",
  values,
});
const line = (...values: string[][]): RegisterValue => ({
  type: "line",
  values,
});

function store(clipboard = { text: "" }, inserted?: string) {
  return new RegisterStore(
    {
      read: () => clipboard.text,
      write: (t) => {
        clipboard.text = t;
      },
    },
    {
      lastInserted: () => inserted,
      fileName: () => "src/a.ts",
      lastSearch: () => "fo+",
    },
  );
}

describe("the register store", () => {
  it("named registers, append, the unnamed register", () => {
    const r = store();
    r.yank("a", char(["foo"]));
    expect(r.get("a")).toEqual(char(["foo"]));
    expect(r.get('"')).toEqual(char(["foo"]));
    r.yank("A", char(["bar"]));
    expect(r.get("a")).toEqual(char(["foobar"]));
    // a linewise value appended makes the register linewise, on a new line
    r.yank("A", line(["baz"]));
    expect(r.get("a")).toEqual(line(["foobar", "baz"]));
    expect(r.get(undefined)).toEqual(line(["foobar", "baz"]));
  });

  it('"0 keeps the last yank with no register named; "_ keeps nothing', () => {
    const r = store();
    r.yank(undefined, char(["one"]));
    r.yank("b", char(["two"]));
    r.delete(undefined, line(["gone"]));
    expect(r.get("0")).toEqual(char(["one"]));
    r.delete("_", char(["x"]));
    expect(r.get("_")).toBeUndefined();
    expect(r.get('"')).toEqual(line(["gone"]));
  });

  it('numbered registers shift on a delete of a line or more; small deletes go to "-', () => {
    const r = store();
    for (const n of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]) {
      r.delete(undefined, line([n]));
    }
    expect(r.get("1")).toEqual(line(["10"]));
    expect(r.get("9")).toEqual(line(["2"]));
    r.delete(undefined, char(["w"]));
    expect(r.get("-")).toEqual(char(["w"]));
    expect(r.get("1")).toEqual(line(["10"]));
    // a multi-line characterwise delete is not small
    r.delete(undefined, char(["a", "b"]));
    expect(r.get("1")).toEqual(char(["a", "b"]));
    // the motions % ( ) ` / ? n N { } always use "1, and "- too within a line
    r.delete(undefined, char(["(x)"]), { numbered: true });
    expect(r.get("1")).toEqual(char(["(x)"]));
    expect(r.get("-")).toEqual(char(["(x)"]));
  });

  it("read-only registers, and names that are none", () => {
    const r = store({ text: "" }, "typed");
    expect(r.get(".")).toEqual(char(["typed"]));
    expect(r.get("%")).toEqual(char(["src/a.ts"]));
    expect(r.get(":")).toBeUndefined();
    expect(r.get("/")).toEqual(char(["fo+"]));
    expect(() => r.yank("/", char(["x"]))).toThrow(/read-only/u);
    r.setReadOnly(":", "s/a/b/");
    expect(r.get(":")).toEqual(char(["s/a/b/"]));
    expect(() => r.yank(".", char(["x"]))).toThrow(/read-only/u);
    expect(r.isValid("$")).toBe(false);
    expect(r.isValid("Q")).toBe(true);
    expect(() => r.get("$")).toThrow(/no register/u);
  });

  it("one value per cursor, and a put spreads only when the counts match", () => {
    const r = store();
    const three = char(["a"], ["b"], ["c"]);
    expect(r.forPut(three, 3)).toEqual([char(["a"]), char(["b"]), char(["c"])]);
    expect(r.forPut(three, 2)).toEqual([
      char(["a", "b", "c"]),
      char(["a", "b", "c"]),
    ]);
    expect(r.forPut(char(["x"]), 2)).toEqual([char(["x"]), char(["x"])]);
  });
});

describe("the system clipboard", () => {
  it("writes the values joined, and reads DevHub's own text back split", () => {
    const board = { text: "" };
    const r = store(board);
    r.yank("+", char(["a"], ["b"]));
    expect(board.text).toBe("a\nb");
    expect(r.get("+")).toEqual(char(["a"], ["b"]));
    r.yank("*", line(["x"], ["y"]));
    expect(board.text).toBe("x\ny\n");
    expect(r.get("*")).toEqual(line(["x"], ["y"]));
  });

  it("a foreign text is one value, linewise when it ends in a line end", () => {
    const board = { text: "" };
    const clipboard = new Clipboard({
      read: () => board.text,
      write: (t) => void (board.text = t),
    });
    clipboard.write(char(["mine"]));
    board.text = "line\n";
    expect(clipboard.read()).toEqual(line(["line"]));
    board.text = "a\r\nb";
    expect(clipboard.read()).toEqual(char(["a", "b"]));
    board.text = "";
    expect(clipboard.read()).toBeUndefined();
  });

  it("values as text", () => {
    expect(valueText(char(["a", "b"], ["c"]))).toBe("a\nb\nc");
    expect(valueText(line(["a"], ["b", "c"]))).toBe("a\nb\nc\n");
  });
});

// ---- through the keys ------------------------------------------------------------

/** O1's `y`, as far as these cases need: one value per target, the cursor to the target's start. */
const yank = defineOperator({
  id: "yank",
  keys: ["y"],
  repeatable: false,
  run(ctx, targets) {
    ctx.registers.yank(ctx.register, {
      type: targets[0].type,
      values: targets.map((t) => targetText(ctx.buffer, t)),
    });
    for (const t of targets) {
      if (t.type === "char") {
        ctx.placeCursor(t.cursor, {
          lineNumber: t.range.startLineNumber,
          column: t.range.startColumn,
        });
      }
    }
  },
});

/** A2's `p`, linewise below and characterwise after the cursor, spread over the cursors. */
const put = defineAction({
  title: "テスト",
  english: "Test",
  id: "put",
  keys: ["p"],
  repeatable: true,
  run(ctx, count) {
    const value = ctx.registers.get(ctx.register);
    if (!value) {
      ctx.error(`E353: Nothing in register ${ctx.register ?? '"'}`);
      return;
    }
    const each = ctx.registers.forPut(value, ctx.cursors.cursors.length);
    ctx.cursors.cursors.forEach((c, i) => {
      const lines = each[i].values[0];
      const { lineNumber } = c.head;
      if (each[i].type === "line") {
        const text = Array.from({ length: count }, () =>
          lines.map((l) => `\n${l}`).join(""),
        ).join("");
        const end = ctx.buffer.getLineMaxColumn(lineNumber);
        const edit = ctx.edit(
          {
            startLineNumber: lineNumber,
            startColumn: end,
            endLineNumber: lineNumber,
            endColumn: end,
          },
          text,
        );
        ctx.placeCursor(i, (after) => ({
          lineNumber: after.rangeOf(edit).startLineNumber + 1,
          column: 1,
        }));
      } else {
        const at = Math.min(
          c.head.column + 1,
          ctx.buffer.getLineMaxColumn(lineNumber),
        );
        const edit = ctx.edit(
          {
            startLineNumber: lineNumber,
            startColumn: at,
            endLineNumber: lineNumber,
            endColumn: at,
          },
          lines.join("\n").repeat(count),
        );
        ctx.placeCursor(i, (after) => {
          const r = after.rangeOf(edit);
          return { lineNumber: r.endLineNumber, column: r.endColumn - 1 };
        });
      }
    });
  },
});

const vim = (text: string, options: { clipboard?: string } = {}) =>
  harness(text, { entries: [yank, put], ...options });

describe("registers through the keys", () => {
  it("system clipboard register", () => {
    const v = vim("|hello world").keys('"+yiw');
    expect(v.clipboard).toBe("hello");
    const w = vim("|x").keys('"+yy');
    expect(w.clipboard).toBe("x\n");
    vim("|ab", { clipboard: "line\n" }).keys('"+p').is("ab\n|line");
    vim("|ab", { clipboard: "xy" }).keys('"+p').is("ax|yb");
  });

  it("dd yy p P: the unnamed register, named ones, a count", () => {
    vim("|a\nb\nc").keys("yyp").is("a\n|a\nb\nc");
    vim("|ab").keys("ylp").is("a|ab");
    vim("|ab").keys("xp").is("b|a");
    vim("|abc").keys('"ayl"ap').is("a|abc");
    vim("|a\nb").keys("ddp").is("b\n|a");
    const v = vim("|a\nb\nc").keys("dd");
    expect(v.register("1")).toEqual(line(["a"]));
    expect(v.register('"')).toEqual(line(["a"]));
    expect(vim("|abc").keys("x").register("-")).toEqual(char(["a"]));
  });

  it("a register that is none makes the command fail", () => {
    const v = vim("|abc").keys('"$x');
    v.is("|abc");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("N cursors yank one value each, and a put spreads them back", () => {
    const v = vim("|ab\n|cd\n‖ef").keys("yl");
    expect(v.register("0")).toEqual(char(["a"], ["c"], ["e"]));
    v.keys("p").is("a|ab\nc|cd\ne‖ef");
    // with one cursor the values are put as one, joined as lines
    expect(vim("|ab\n|cd").keys('"ayl<Esc>"ap').buffer.getValue()).toBe(
      "aa\ncb\ncd",
    );
  });

  it('"1p... puts the next numbered register at each .', () => {
    const v = vim("|a\nb\nc\nx").keys("dddddd");
    v.is("|x");
    v.keys('"1p..').is("x\nc\nb\n|a");
  });
});
