// @vitest-environment jsdom

/** Words drawn in an Editor window (a preview's) are selected and copied like any others. */

import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { copiesWords } from "../../shell/selection";
import { monacoUnderJsdom } from "../monaco/jsdom.testKit";
import { TestEditor } from "./controller.testKit";

beforeAll(() => {
  monacoUnderJsdom();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  vi.useRealTimers();
});

async function drawn() {
  const e = new TestEditor({ files: { "/w/a.md": "words\n" } });
  await e.open("/w/a.md");
  const { frame } = e.controller.windows.current!;
  const words = document.createElement("p");
  words.className = "devhub-editor-preview-body";
  words.textContent = "words";
  const ground = document.createElement("div");
  frame.append(words, ground);
  /** A press as the browser makes one: the focus moves as its default. */
  const press = (at: HTMLElement) => {
    at.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    frame.focus();
  };
  const release = (at: HTMLElement) => {
    at.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    vi.runOnlyPendingTimers();
  };
  return { frame, words, ground, press, release };
}

it("leaves the focus on the frame while words are selected in it", async () => {
  const { frame, words, press, release } = await drawn();
  press(words);
  expect(document.activeElement).toBe(frame);
  document.getSelection()!.selectAllChildren(words);
  release(words);
  expect(document.activeElement).toBe(frame);
});

it("gives the keys to the editor's field at a press that selected nothing", async () => {
  const { frame, words, ground, press, release } = await drawn();
  const field = frame.querySelector("textarea");
  press(ground);
  expect(document.activeElement).toBe(field);
  press(words);
  release(words);
  expect(document.activeElement).toBe(field);
});

it("copies the words selected, and leaves a field's copy to the field", async () => {
  const { frame, words } = await drawn();
  const asked = (at: Element) => {
    let answer: boolean | undefined;
    at.addEventListener(
      "copy",
      (event) => {
        answer = copiesWords(event);
      },
      { once: true },
    );
    at.dispatchEvent(new Event("copy"));
    return answer;
  };
  expect(asked(frame)).toBe(false);
  document.getSelection()!.selectAllChildren(words);
  expect(asked(frame)).toBe(true);
  expect(asked(frame.querySelector("textarea")!)).toBe(false);
});
