import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";
import {
  findBackward,
  findForward,
  repeatFind,
  repeatFindReverse,
  tillBackward,
  tillForward,
} from "./find";

const entries = [
  findForward,
  findBackward,
  tillForward,
  tillBackward,
  repeatFind,
  repeatFindReverse,
];
const v = (text: string) => vim(text, { entries });

describe("f F t T", () => {
  it("move to and before the character, with counts", () => {
    v("|a,b,c,d").keys("f,").is("a|,b,c,d");
    v("|a,b,c,d").keys("2f,").is("a,b|,c,d");
    v("|a,b,c,d").keys("t,").is("|a,b,c,d");
    v("|a,b,c,d").keys("2t,").is("a,|b,c,d");
    v("a,b,c|,d").keys("F,").is("a,b|,c,d");
    v("a,b,c|,d").keys("2F,").is("a|,b,c,d");
    v("a,b,c|,d").keys("T,").is("a,b,|c,d");
    v("a,b,c,|d").keys("2T,").is("a,b,|c,d");
  });

  it("fail without the character or with too few of them", () => {
    const x = v("|a,b").keys("fz");
    x.is("|a,b");
    expect(x.engine.lastFailed).toBe(true);
    v("|a,b").keys("2f,").is("|a,b");
    v("a|,b").keys("F,").is("a|,b");
  });

  it("stay in the line", () => {
    v("|ab\nc,d").keys("f,").is("|ab\nc,d");
  });

  it("work with operators: f and t inclusive, F and T exclusive", () => {
    v("|a,b,c").keys("df,").is("|b,c");
    v("|a,b,c").keys("dt,").is("|,b,c");
    v("a,b|,c").keys("dF,").is("a|,c");
    v("a,b|,c").keys("dT,").is("a,|,c");
  });

  it("match by grapheme, and take an IME commit as the character", () => {
    v("|ab、cd").keys("f").commit("、").is("ab|、cd");
    v("|abée").keys("fe").is("abé|e");
    v("|a日本b").keys("f").commit("日本").is("a|日本b");
    v("|ab、cd").keys("df").commit("、").is("|cd");
  });

  it("move every cursor", () => {
    v("|a,b\n|c,d,e").keys("f,").is("a|,b\nc|,d,e");
    v("|a,b\n|cd").keys("f,").is("a‖,b\n|cd");
    v("|a,b,c\n|d,e,f").keys("df,").is("|b,c\n|e,f");
  });
});

describe("; and ,", () => {
  it("repeat the last find, and reverse it", () => {
    v("|a,b,c,d").keys("f,;").is("a,b|,c,d");
    v("|a,b,c,d").keys("f,2;").is("a,b,c|,d");
    v("|a,b,c,d").keys("f,;,").is("a|,b,c,d");
    v("a,b,c|,d").keys("F,;").is("a|,b,c,d");
    v("a,b,c|,d").keys("F,,").is("a,b,c|,d");
  });

  it("do not stay in place after t", () => {
    v("|a,b,c,d").keys("t,;").is("a,|b,c,d");
    v("|a,b,c,d").keys("t,;;").is("a,b,|c,d");
    v("a,b,c,|d").keys("T,;").is("a,b,|c,d");
  });

  it("fail with no find before, or at the end", () => {
    const x = v("|a,b").keys(";");
    expect(x.engine.lastFailed).toBe(true);
    v("|a,b").keys("f,;").is("a|,b");
  });

  it("work with operators, by the direction they go", () => {
    v("|a,b,c,d").keys("f,d;").is("a|c,d");
    v("a,b,c|,d").keys("F,d,").is("a,b|d");
  });

  it("move every cursor", () => {
    v("|a,b,c\n|d,e,f").keys("f,;").is("a,b|,c\nd,e|,f");
  });
});

describe("f t F T ; , together", () => {
  it("find, stop before, and repeat either way", () => {
    v("|a,b,c,d").keys("f,").is("a|,b,c,d");
    v("|a,b,c,d").keys("2f,").is("a,b|,c,d");
    v("|a,b,c,d").keys("f,;").is("a,b|,c,d");
    v("|a,b,c,d").keys("t,").is("|a,b,c,d");
    v("|abc,def,").keys("t,;").is("abc,de|f,");
    v("a,b,c,|d").keys("F,").is("a,b,c|,d");
    v("a,b,c,|d").keys("T,").is("a,b,c,|d");
    v("a,b,c,|d").keys("F,,").is("a,b,c|,d");
  });

  it("N cursors", () => {
    v("|abc,def,\n|ab,cd,").keys("t,;").is("abc,de|f,\nab,c|d,");
    v("a,b,c,|d\nx,|y").keys("F,").is("a,b,c‖,d\nx|,y");
  });
});

describe("; and , after t and T, checked against Vim ('cpoptions' without ;)", () => {
  it("; after t or T jumps past the adjacent match, with a count of 1 only", () => {
    v("|a,b,c,d").keys("t,;").is("a,|b,c,d");
    v("|a,b,c,d").keys("t,;;").is("a,b,|c,d");
    v("a,b,c,|d").keys("T,;").is("a,b,|c,d");
    v("|a,,b").keys("t,;").is("a|,,b");
    v("|a,b,c,d").keys("t,2;").is("a,|b,c,d");
    v("|a,b,c,d").keys("2t,;").is("a,b,|c,d");
  });

  it(", reverses, and fails where there is nothing that way", () => {
    const x = v("|a,b,c,d").keys("t,,");
    x.is("|a,b,c,d");
    expect(x.engine.lastFailed).toBe(true);
    v("a,b,c,|d").keys("T,,").is("a,b,c,|d");
    v("|a,b,c,d").keys("f,;,").is("a|,b,c,d");
    v("a,b,c,|d").keys("F,;").is("a,b|,c,d");
  });

  it("with operators", () => {
    v("|a,b,c,d").keys("t,d;").is("|,c,d");
    v("a,b,c,|d").keys("T,d;").is("a,b,|d");
    v("a,b,c,|d").keys("F,d,").is("a,b,c|,d");
  });
});
