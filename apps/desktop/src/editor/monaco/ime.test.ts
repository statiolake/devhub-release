import { describe, expect, it } from "vitest";
import { IME_IDLE, imeStep, type ImeEvent, type ImeState } from "./ime";

/** Run events from idle; every commit, in order. */
function commits(events: readonly ImeEvent[]): string[] {
  let state: ImeState = IME_IDLE;
  const out: string[] = [];
  for (const e of events) {
    const step = imeStep(state, e);
    state = step.state;
    if (step.commit !== undefined) out.push(step.commit);
  }
  return out;
}

const input = (
  inputType: string,
  data: string | null,
  isComposing = false,
): ImeEvent => ({ type: "input", inputType, data, isComposing });

describe("the commit-once rule", () => {
  it("a composition commits once, at compositionend (Chromium's order)", () => {
    expect(
      commits([
        { type: "compositionstart" },
        input("insertCompositionText", "に", true),
        input("insertCompositionText", "日本", true),
        // Chromium's input for the commit itself, still composing
        input("insertCompositionText", "日本", true),
        { type: "compositionend", data: "日本" },
      ]),
    ).toEqual(["日本"]);
  });

  it("the input after compositionend as Safari spells it is no second commit", () => {
    expect(
      commits([
        { type: "compositionstart" },
        { type: "compositionend", data: "é" },
        input("insertFromComposition", "é"),
      ]),
    ).toEqual(["é"]);
  });

  it("an input while composing is the composition's", () => {
    expect(
      commits([{ type: "compositionstart" }, input("insertText", "x")]),
    ).toEqual([]);
  });

  it("an empty compositionend (cancelled) commits nothing", () => {
    expect(
      commits([
        { type: "compositionstart" },
        { type: "compositionend", data: "" },
      ]),
    ).toEqual([]);
  });

  it("text input with no composition is a commit; deletions are not", () => {
    expect(
      commits([
        input("insertText", "a"),
        input("deleteContentBackward", null),
        input("insertFromPaste", "p"),
      ]),
    ).toEqual(["a"]);
  });

  it("a reset drops the composition in flight", () => {
    expect(
      commits([
        { type: "compositionstart" },
        { type: "reset" },
        input("insertText", "b"),
      ]),
    ).toEqual(["b"]);
  });
});
