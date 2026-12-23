// @vitest-environment jsdom

import { expect, it } from "vitest";
import { answerKey } from "./answerKey";

const pressed = (html: string, init: KeyboardEventInit = {}) => {
  document.body.innerHTML = html;
  return answerKey(
    new KeyboardEvent("keydown", { key: "Enter", ...init }),
    document.body.firstElementChild!,
  );
};

it("answers with Return on the question and in a field of one line", () => {
  expect(pressed("<div></div>")).toBe("answer");
  expect(pressed("<input />")).toBe("answer");
});

it("leaves Return to a control it works, and to a field of several lines", () => {
  expect(pressed("<button></button>")).toBeUndefined();
  expect(pressed("<select></select>")).toBeUndefined();
  expect(pressed("<textarea></textarea>")).toBeUndefined();
});

it("answers nothing with a Return held down, on a button neither", () => {
  expect(pressed("<div></div>", { repeat: true })).toBe("held");
  expect(pressed("<button></button>", { repeat: true })).toBe("held");
});

it("is not Return with a modifier, nor one an input method took", () => {
  expect(pressed("<div></div>", { shiftKey: true })).toBeUndefined();
  expect(pressed("<div></div>", { isComposing: true })).toBeUndefined();
});
