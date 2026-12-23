import { describe, expect, it } from "vitest";
import { IME_IDLE, imeStep, type ImeEvent, type ImeState } from "./ime.js";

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

function run(events: readonly ImeEvent[]): {
  commits: string[];
  state: ImeState;
  preedits: string[];
} {
  let state = IME_IDLE;
  const commits: string[] = [];
  const preedits: string[] = [];
  for (const event of events) {
    const step = imeStep(state, event);
    state = step.state;
    if (step.commit !== undefined) commits.push(step.commit);
    preedits.push(state.preedit);
  }
  return { commits, state, preedits };
}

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

  it("shows a Japanese preedit and sends only the committed text, once", () => {
    const { commits, preedits, state } = run([
      { type: "compositionstart" },
      { type: "compositionupdate", data: "に" },
      {
        type: "input",
        inputType: "insertCompositionText",
        data: "に",
        isComposing: true,
      },
      { type: "compositionupdate", data: "にほんご" },
      {
        type: "input",
        inputType: "insertCompositionText",
        data: "にほんご",
        isComposing: true,
      },
      { type: "compositionupdate", data: "日本語" },
      // Chromium's own input for the commit, then the end: one commit.
      {
        type: "input",
        inputType: "insertFromComposition",
        data: "日本語",
        isComposing: true,
      },
      { type: "compositionend", data: "日本語" },
    ]);
    expect(commits).toEqual(["日本語"]);
    expect(preedits).toContain("にほんご");
    expect(state).toEqual(IME_IDLE);
  });

  it("a paste is text of its own only where the reader says so", () => {
    const paste = input("insertFromPaste", "p");
    expect(imeStep(IME_IDLE, paste).commit).toBeUndefined();
    expect(imeStep(IME_IDLE, paste, { pastes: true }).commit).toBe("p");
  });
});
