/**
 * Put (`docs/editor.md` "Registers"). Ported from devhubVim's "dd yy p P with
 * counts" and "p P gp gP ]p, linewise, charwise, multi-line". `y` is O1's:
 * a stand-in under its id. Block puts are in `visualBlock.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { defineOperator } from "../registry";
import { targetText } from "../targets";
import { vimWithVimKeys as harness } from "../testing/vimKeys";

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

const vim = (
  text: string,
  options: { clipboard?: string; options?: Record<string, boolean> } = {},
) => harness(text, { entries: [yank], ...options });

describe("p and P", () => {
  it("linewise, with counts", () => {
    vim("|a\nb\nc").keys("yyp").is("a\n|a\nb\nc");
    vim("|a\nb\nc").keys("yyP").is("|a\na\nb\nc");
    vim("|a\nb\nc").keys("yy2p").is("a\n|a\na\nb\nc");
    vim("|a\nb").keys("ddp").is("b\n|a");
    vim("a\n|b").keys("yyp").is("a\nb\n|b");
    vim("a\n  |b", { clipboard: "x\n" }).keys('"+P').is("a\n|x\n  b");
  });

  it("characterwise", () => {
    vim("|ab").keys("ylp").is("a|ab");
    vim("|ab").keys("xp").is("b|a");
    vim("|abc").keys('"ayl"ap').is("a|abc");
    vim("a|b").keys("ylP").is("a|bb");
    vim("|ab").keys("yl3p").is("aaa|ab");
    vim("|").keys("ylp").is("|");
    vim("|ab\ncd", { clipboard: "x\ny" }).keys('"+P').is("|x\nyab\ncd");
    vim("a|b", { clipboard: "x\ny" }).keys('"+p').is("ab|x\ny");
  });

  it("an empty register fails", () => {
    const v = vim("|ab").keys("p");
    v.is("|ab");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("the system clipboard", () => {
    vim("|ab", { clipboard: "line\n" }).keys('"+p').is("ab\n|line");
    vim("|ab", { clipboard: "xy" }).keys('"+p').is("ax|yb");
  });

  it("N cursors put one value each, or the whole register", () => {
    vim("|ab\n|cd\n‖ef").keys("yl").keys("p").is("a|ab\nc|cd\ne‖ef");
    vim("|a\n|b\n‖c").keys("yyP").is("|a\na\n|b\nb\n‖c\nc");
    vim("|a\n|b").keys("yyp").is("a\n|a\nb\n|b");
    // one yank, two cursors: the whole register at each
    vim("|ab\ncd").keys('"ayl<Esc>"ap').is("a|ab\ncd");
  });

  it("repeats with .", () => {
    vim("|a\nb").keys("yyp.").is("a\na\n|a\nb");
  });
});

describe("gp and gP", () => {
  it("put the cursor after the text", () => {
    vim("a\n|b").keys("yygp").is("a\nb\n|b");
    vim("|a\nb\nc").keys("yygP").is("a\n|a\nb\nc");
    vim("|a\nb\nc").keys("yygp").is("a\na\n|b\nc");
    vim("|ab").keys("ylgp").is("aa|b");
    vim("|ab").keys("yl2gP").is("aa|ab");
  });

  it("N cursors", () => {
    vim("|a\n|b\nc").keys("yygp").is("a\na\n|b\nb\n|c").isMode("normal");
  });
});

describe("]p [p ]P [P", () => {
  it("take the indent of the cursor's line", () => {
    const board = {
      clipboard: "y\n",
      options: { "editor.insert_spaces": false },
    };
    vim("\t|x", board).keys('"+]p').is("\tx\n\t|y");
    vim("\t|x", board).keys('"+[p').is("\t|y\n\tx");
    vim("\t|x", board).keys('"+]P').is("\t|y\n\tx");
    vim("\t|x", board).keys('"+[P').is("\t|y\n\tx");
    vim("\t|x", board).keys('"+2]p').is("\tx\n\t|y\n\ty");
  });

  it("keep the distance between lines", () => {
    vim("    |c", { clipboard: "a\n  b\n" })
      .keys('"+]p')
      .is("    c\n    |a\n      b");
    vim("|c", { clipboard: "    a\n      b\n" }).keys('"+]p').is("c\n|a\n  b");
  });

  it("act as p on a characterwise text, and use tabs without expandtab", () => {
    vim("|ab").keys("yl]p").is("a|ab");
    vim("|ab").keys("yl[p").is("|aab");
    harness("\t\t|b", {
      clipboard: "a\n",
      options: { "editor.insert_spaces": false },
    })
      .keys('"+[p')
      .is("\t\t|a\n\t\tb");
  });

  it("N cursors", () => {
    vim("|a\n  |b", { clipboard: "x\n" }).keys('"+[p').is("|x\na\n  |x\n  b");
  });
});
