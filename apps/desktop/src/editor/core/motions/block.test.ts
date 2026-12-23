import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";
import {
  paragraphBackward,
  paragraphForward,
  sectionBackward,
  sectionEndBackward,
  sectionEndForward,
  sectionForward,
  sentenceBackward,
  sentenceForward,
} from "./block";
import { left, right } from "./char";
import { deleteOperator } from "../operators/delete";

const entries = [
  sentenceBackward,
  sentenceForward,
  paragraphBackward,
  paragraphForward,
  sectionForward,
  sectionBackward,
  sectionEndForward,
  sectionEndBackward,
  left,
  right,
  deleteOperator,
];
const v = (text: string) => vim(text, { entries });

describe("( )", () => {
  it("move by sentence, with counts", () => {
    v("|One. Two three.  Four").keys(")").is("One. |Two three.  Four");
    v("|One. Two three.  Four").keys("2)").is("One. Two three.  |Four");
    v("One. Two three.  F|our").keys("(").is("One. Two three.  |Four");
    v("One. Two three.  F|our").keys("((").is("One. |Two three.  Four");
  });

  it("end sentences at closing brackets and quotes, and at paragraphs", () => {
    v('|He said "go." Then left.').keys(")").is('He said "go." |Then left.');
    v("|a b\n\nc d").keys(")").is("a b\n|\nc d");
    v("a b\n\n|c d").keys("(").is("a b\n|\nc d");
  });

  it("fail past the last sentence, and reach the end after an operator", () => {
    const x = v("|One. Two").keys("3)");
    x.is("|One. Two");
    expect(x.engine.lastFailed).toBe(true);
    v("One. |Two").keys("d)").is("One.| ");
    v("One. T|wo").keys("d(").is("One. |wo");
  });

  it("move every cursor", () => {
    v("|A b. C d.\n|E f. G h.").keys(")").is("A b. |C d.\nE f. |G h.");
  });
});

describe("{ }", () => {
  it("move to the empty line, with counts", () => {
    v("|a\nb\n\nc\nd").keys("}").is("a\nb\n|\nc\nd");
    v("|a\nb\n\nc\nd").keys("2}").is("a\nb\n\nc\n|d");
    v("a\nb\n\nc\n|d").keys("{").is("a\nb\n|\nc\nd");
    v("a\n\nb\n\nc\n|d").keys("2{").is("a\n|\nb\n\nc\nd");
  });

  it("do not stop at a blank line that has spaces", () => {
    v("|a\n \nb\n\nc").keys("}").is("a\n \nb\n|\nc");
  });

  it("go to the end of the buffer, or the start, and fail past them", () => {
    v("|a\nbc").keys("}").is("a\nb|c");
    v("a\n|bc").keys("{").is("|a\nbc");
    const x = v("|a\nb\n\nc").keys("3}");
    x.is("|a\nb\n\nc");
    expect(x.engine.lastFailed).toBe(true);
  });

  it("work with operators", () => {
    v("|a\nb\n\nc").keys("d}").is("|\nc");
    v("|a\nb").keys("d}").is("|");
    v("a\nb\n|c\n\nd").keys("d{").is("|c\n\nd");
  });

  it("move every cursor", () => {
    v("|a\n\nb\n|c\n\nd").keys("}").is("a\n|\nb\nc\n|\nd");
  });
});

describe("[[ ]] [] ][", () => {
  it("move to a line starting with { or }", () => {
    v("|a\n{\nb\n}\n{\nc").keys("]]").is("a\n|{\nb\n}\n{\nc");
    v("a\n{\nb\n}\n|{\nc").keys("[[").is("a\n|{\nb\n}\n{\nc");
    v("a\n}\nb\n|}\nx").keys("[]").is("a\n|}\nb\n}\nx");
    v("|a\n{\nb\n}\nx").keys("][").is("a\n{\nb\n|}\nx");
    v("|a\n{\nb\n}\n{\nc").keys("2]]").is("a\n{\nb\n}\n|{\nc");
  });

  it("go to the first non-blank of the line", () => {
    v("|a\n{ b").keys("]]").is("a\n|{ b");
  });

  it("go to the buffer's ends, and ]] after an operator also stops at }", () => {
    v("|a\nb").keys("]]").is("a\n|b");
    v("a\n|b").keys("[[").is("|a\nb");
    v("|a\nb\n}\nc\nd").keys("d]]").is("|c\nd");
  });

  it("move every cursor", () => {
    v("|a\n{\nb\n|c\n{\nd").keys("]]").is("a\n|{\nb\nc\n|{\nd");
  });
});
