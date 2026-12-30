import { describe, expect, it } from "vitest";
import { vim } from "../../vim.testKit";
import { parseGlobal } from "./global";

describe("parseGlobal", () => {
  it("the argument", () => {
    expect(parseGlobal("/x/d")).toMatchObject({ pattern: "x", command: "d" });
    expect(parseGlobal("!a\\!b!s/a/b/")).toMatchObject({
      pattern: "a!b",
      command: "s/a/b/",
    });
    expect(parseGlobal("/x/")).toMatchObject({ pattern: "x", command: "p" });
    expect(parseGlobal("x")).toBeUndefined();
  });
});

describe(":g :v", () => {
  it("a line joined to the one before is not visited after", () => {
    vim("|a1\na2\na3\na4\nb").keys(":g/a/j<CR>").is("a1 a2\n|a3 a4\nb");
    vim("|a1\na2\na3\na4\nb").keys(":g/a/normal J<CR>").is("a1 a2\na3| a4\nb");
  });

  it("u goes back to where it was typed", () => {
    vim("xa\nb\nxc\nd|e").keys(":g/x/d<CR>u").is("xa\nb\nxc\nd|e");
  });

  it("with :d :s :normal, one undo step", () => {
    vim("|a1\nb\na2\nc").keys(":g/a/d<CR>").is("b\n|c");
    expect(vim("|a1\nb\na2\nc").keys(":v/a/d<CR>").buffer.getValue()).toBe(
      "a1\na2",
    );
    vim("|a1\nb\na2").keys(":g/a/s/\\d/X/<CR>").is("aX\nb\n|aX");
    const v = vim("|a1\nb\na2\nc").keys(":g/a/d<CR>u");
    v.is("|a1\nb\na2\nc");
  });

  it("leaves the cursor where the last command did, and :s nothing to repeat", () => {
    vim("|x\n  ab a").keys(":g/a/normal $x<CR>").is("x\n  ab| ");
    const v = vim("|xa").keys(":g/a/y<CR>:&&<CR>").is("|xa");
    expect(v.engine.lastFailed).toBe(true);
    vim("|a1\n  b\na2\n  c").keys(":g/a/d<CR>").is("  b\n  |c");
    vim("|x\n  a\t").keys(":g/a/s/a/b/<CR>").is("x\n  |b\t");
  });

  it(":g! is :v; a range limits it", () => {
    expect(vim("|a\nb\na").keys(":g!/a/d<CR>").buffer.getValue()).toBe("a\na");
    vim("|a\na\na\na").keys(":2,3g/a/s/a/b/<CR>").is("a\nb\n|b\na");
  });

  it("no match is a message; the default shows the lines; | belongs to the command", () => {
    const v = vim("|a\nb");
    v.keys(":g/z/d<CR>");
    expect(v.engine.message?.text).toBe("見つかりません: z");
    v.keys(":v/[ab]/d<CR>");
    expect(v.engine.message?.text).toBe(
      "パターンが全ての行で見つかりました: [ab]",
    );
    v.keys(":g/b/<CR>");
    expect(v.engine.message?.text).toBe("b");
    vim("|a\nb\na").keys(":g/a/s/a/x/ | s/x/y/<CR>").is("y\nb\n|y");
  });

  it("errors, the last search, a failing command stops it", () => {
    const v = vim("|a\nb\na");
    v.keys(":g<CR>");
    expect(v.engine.message?.text).toBe("以前の検索パターンがありません");
    v.keys(":gx<CR>");
    expect(v.engine.lastFailed).toBe(true);
    v.keys(":g/(/d<CR>");
    expect(v.engine.message?.code).toBe("E383");
    v.keys(":g/a/nosuch<CR>").is("|a\nb\na");
    expect(v.engine.message?.code).toBe("E492");
  });

  it("N cursors: collapses to one; :g in :g", () => {
    vim("|a\nb\n‖a").keys(":g/a/d<CR>").is("|b");
    expect(vim("|a\nb").keys(":g/a/g/b/d<CR>").engine.message?.text).toBe(
      "見つかりません: b",
    );
  });
});

describe(":g goes on", () => {
  it("after a line where :s finds nothing, or a key only beeps", () => {
    vim("|a\nab").keys(":g/a/s/b/c/<CR>").is("a\n|ac");
    vim("|a\nabx").keys(":g/a/norm fxD<CR>").is("a\na|b");
  });
  it("to the lines after an empty one that was copied", () => {
    const v = vim("|a\n\nb").keys(":g/^/t.<CR>");
    expect(v.buffer.getValue()).toBe("a\na\n\n\nb\nb");
  });
});
