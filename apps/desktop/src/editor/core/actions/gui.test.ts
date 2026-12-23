/**
 * The GUI keys (`docs/editor.md` "GUI keys the editor owns"). `y` and the ex
 * command `write` are stand-ins under their ids.
 */

import { describe, expect, it } from "vitest";
import { defineEx, defineOperator } from "../registry";
import { targetText } from "../targets";
import { vimWithVimKeys as harness } from "../vimKeys.testKit";

const yank = defineOperator({
  id: "yank",
  keys: ["y"],
  repeatable: false,
  run(ctx, targets) {
    ctx.registers.yank(ctx.register, {
      type: targets[0].type,
      values: targets.map((t) => targetText(ctx.buffer, t)),
    });
  },
});

const written: string[] = [];
const write = defineEx({
  name: "write",
  title: "write",
  english: "test",
  abbreviation: "w",
  bang: true,
  run(ctx) {
    written.push(
      Array.from({ length: ctx.buffer.getLineCount() }, (_, i) =>
        ctx.buffer.getLineContent(i + 1),
      ).join("\n"),
    );
  },
});

const vim = (text: string, options: Parameters<typeof harness>[1] = {}) =>
  harness(text, { entries: [yank, write], ...options });

describe("<D-v>", () => {
  it("pastes before the cursor in normal mode, as one undo step", () => {
    const v = vim("a|bc", { clipboard: "XY" }).keys("<D-v>");
    v.is("aX|Ybc");
    v.keys("u").is("a|bc");
  });

  it("puts a linewise clipboard above the line", () => {
    vim("a\n|b", { clipboard: "x\n" }).keys("<D-v>").is("a\n|x\nb");
  });

  it("leaves the registers alone", () => {
    const v = vim("|abc", { clipboard: "X" }).keys("yl<D-v>");
    expect(v.register('"')?.values).toEqual([["a"]]);
  });

  it("replaces the selection in visual mode and leaves it", () => {
    const v = vim("a[bc]d", { clipboard: "XY" }).keys("<D-v>");
    v.is("aX|Yd").isMode("normal");
    expect(v.register('"')).toBeUndefined();
  });

  it("types the clipboard in insert mode, as one undo step", () => {
    const v = vim("a|bc", { clipboard: "x\ny" }).keys("i<D-v>");
    v.is("ax\ny|bc").isMode("insert");
    v.keys("<Esc>u").is("a|bc");
  });

  it("gives every cursor the text from another app", () => {
    vim("|a\n|b", { clipboard: "X" }).keys("<D-v>").is("|Xa\n|Xb");
  });

  it("spreads over N cursors what DevHub wrote", () => {
    const v = vim("|a\n|b").keys('"+yl');
    expect(v.clipboard).toBe("a\nb");
    v.keys("<D-v>").is("|aa\n|bb");
  });

  it("types at N cursors in insert mode", () => {
    vim("|a\n|b", { clipboard: "X" }).keys("i<D-v>").is("X|a\nX|b");
  });

  it("does nothing on an empty clipboard", () => {
    vim("|abc").keys("<D-v>").is("|abc");
  });
});

describe("<D-a>", () => {
  it("selects the buffer in visual line mode", () => {
    const v = vim("a\n|b\nc").keys("<D-a>");
    v.isMode("visualLine");
    expect(v.cursors.cursors[0].anchor).toEqual({ lineNumber: 1, column: 1 });
    expect(v.cursors.cursors[0].head.lineNumber).toBe(3);
  });

  it("collapses N cursors to one", () => {
    const v = vim("|a\n|b\nc").keys("<D-a>");
    expect(v.cursors.cursors).toHaveLength(1);
  });

  it("works from visual mode", () => {
    vim("a[b]\nc").keys("<D-a>").isMode("visualLine");
  });
});

describe("<Save>, and the Mac's <D-s> in visual mode", () => {
  it("runs :w", () => {
    written.length = 0;
    vim("a|b").keys("<Save>");
    expect(written).toEqual(["ab"]);
  });

  it("keeps visual mode", () => {
    written.length = 0;
    vim("a[b]c").keys("<D-s>").isMode("visual");
    expect(written).toEqual(["abc"]);
  });

  it("writes once with N cursors", () => {
    written.length = 0;
    vim("|a\n|b").keys("<Save>");
    expect(written).toHaveLength(1);
  });
});

describe("<Find>, and the Mac's <D-f> in visual mode", () => {
  it("starts a / search", () => {
    vim("|a foo b foo").keys("<Find>foo<CR>").is("a |foo b foo");
    vim("|a foo b foo").keys("<Find>foo<CR>n").is("a foo b |foo");
  });

  it("searches from visual mode", () => {
    vim("[a] foo").keys("<D-f>foo<CR>").isMode("visual");
  });

  it("moves every cursor", () => {
    vim("|a foo\n|b foo").keys("<Find>foo<CR>").is("a |foo\nb |foo");
  });
});

describe("<C-n> and <C-p>", () => {
  it("are j and k, with counts", () => {
    vim("|a\nb\nc").keys("<C-n>").is("a\n|b\nc");
    vim("|a\nb\nc").keys("2<C-n>").is("a\nb\n|c");
    vim("a\nb\n|c").keys("<C-p>").is("a\n|b\nc");
  });

  it("move N cursors", () => {
    vim("|a\nb\n|c\nd").keys("<C-n>").is("a\n|b\nc\n|d");
  });

  it("extend a visual selection", () => {
    vim("|a\nb\nc").keys("v<C-n>").isMode("visual");
  });
});

describe("<D-c>", () => {
  it("copies the line in normal mode, leaving the registers alone", () => {
    const v = vim("a\n|b").keys("yl<D-c>");
    expect(v.clipboard).toBe("b\n");
    expect(v.register('"')?.values).toEqual([["b"]]);
    expect(v.register("0")?.values).toEqual([["b"]]);
    v.is("a\n|b").isMode("normal");
  });

  it("copies the selection in visual mode, which stays", () => {
    const v = vim("a[bc]d").keys("<D-c>");
    expect(v.clipboard).toBe("bc");
    expect(v.register('"')).toBeUndefined();
    v.isMode("visual");
  });

  it("copies one value per cursor, which <D-v> spreads again", () => {
    const v = vim("|a\n|b").keys("<D-c>");
    expect(v.clipboard).toBe("a\nb\n");
    v.keys("<D-v>").is("|a\na\n|b\nb");
    vim("[a]x\n[b]y").keys("<D-c><Esc>$<D-v>").is("a|ax\nb|by");
  });
});

describe("<D-x>", () => {
  it("cuts the line in normal mode into the clipboard alone", () => {
    const v = vim("a\n|b\nc").keys("<D-x>");
    v.is("a\n|c");
    expect(v.clipboard).toBe("b\n");
    expect(v.register('"')).toBeUndefined();
    expect(v.register("1")).toBeUndefined();
  });

  it("cuts, whatever the person has `d` for", () => {
    const bindings = (["normal", "visual"] as const).map((mode) => ({
      keys: "d",
      in: mode,
      command: "motion:right",
    }));
    vim("a\n|b\nc", { bindings }).keys("<D-x>").is("a\n|c");
    vim("a[bc]d", { bindings }).keys("<D-x>").is("a|d");
  });

  it("cuts the selection in visual mode, leaving it", () => {
    const v = vim("a[bc]d").keys("<D-x>");
    v.is("a|d").isMode("normal");
    expect(v.clipboard).toBe("bc");
    expect(v.register('"')).toBeUndefined();
  });

  it("cuts at N cursors, as one undo step", () => {
    const v = vim("|a\nb\n|c\nd").keys("<D-x>");
    v.is("|b\n|d");
    expect(v.clipboard).toBe("a\nc\n");
    v.keys("u").is("|a\nb\n|c\nd");
  });
});

describe("in insert mode, CTRL-O and the GUI key", () => {
  it("<D-s> writes and the insert goes on; . does not write again", () => {
    written.length = 0;
    const v = vim("a|b").keys("i<D-s>").isMode("insert");
    expect(written).toEqual(["ab"]);
    v.keys("X<Esc>").is("a|Xb");
    v.keys(".");
    expect(written).toHaveLength(1);
  });

  it("<D-f> searches, then the insert goes on at the match", () => {
    vim("|a foo").keys("i<D-f>foo<CR>").isMode("insert").is("a |foo");
  });

  it("<D-a> selects the buffer, <D-c> copies it, <Esc> goes back to the insert", () => {
    const v = vim("a\n|b").keys("i<D-a>").isMode("visualLine");
    v.keys("<D-c>").isMode("visualLine");
    expect(v.clipboard).toBe("a\nb\n");
    v.keys("<Esc>").isMode("insert");
    vim("a\n|b").keys("i<D-a><D-x>").isMode("insert").is("|");
  });

  it("<D-c> and <D-x> at N cursors", () => {
    const v = vim("|a\n|b\nc").keys("i<D-c>").isMode("insert");
    expect(v.clipboard).toBe("a\nb\n");
    vim("|a\n|b\nc").keys("i<D-x>").isMode("insert").is("|c");
  });
});

describe('off the Mac (docs/editor.md "GUI keys the editor owns")', () => {
  const linux = (text: string, clipboard?: string) =>
    vim(text, { platform: "linux", clipboard });

  it("insert mode pastes on <C-v>, normal mode's <C-v> stays the visual block", () => {
    linux("a|bc", "XY").keys("i<C-v>").is("aXY|bc").isMode("insert");
    linux("a|bc", "XY").keys("<C-v>").isMode("visualBlock");
  });

  it("undoes and redoes on <C-z> <C-S-z>, in normal and insert mode", () => {
    linux("|abc").keys("x<C-z>").is("|abc");
    linux("|abc").keys("x<C-z><C-S-z>").is("|bc");
    const v = linux("|abc").keys("ixy<C-z>");
    v.isMode("insert");
    expect(v.buffer.getValue()).toBe("abc");
  });

  it("writes on <C-s> in normal and insert mode (the signature help keeps <M-i>)", () => {
    written.length = 0;
    linux("|a").keys("<C-s>");
    expect(written).toEqual(["a"]);
    written.length = 0;
    linux("|a").keys("i<C-s>").isMode("insert");
    expect(written).toEqual(["a"]);
  });

  it("searches on insert mode's <C-f>, as CTRL-O and the act's key", () => {
    linux("|a foo b").keys("i<C-f>foo<CR>").is("a |foo b").isMode("insert");
  });

  it("binds no Command key: <D-v> does nothing", () => {
    linux("a|bc", "XY").keys("<D-v>").is("a|bc");
  });

  it("does every act by its own key, as the clipboard's events and the edit menu type it", () => {
    linux("a|bc", "XY").keys("<Paste>").is("aX|Ybc");
    linux("a|bc", "XY").keys("i<Paste>").is("aXY|bc");
    const copied = linux("a|bc").keys("<Copy>");
    expect(copied.clipboard).toBe("abc\n");
    linux("|a\nb").keys("<SelectAll>").isMode("visualLine");
    linux("|a\nb").keys("<Cut>").is("|b");
  });
});
