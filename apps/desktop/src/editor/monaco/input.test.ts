// @vitest-environment jsdom

/** What the Editor's listeners hear, and what they leave to a field in it. */

import { expect, it, vi } from "vitest";
import type { InsertPrimitives } from "../core/view";
import { listenInput, type InputTarget } from "./input";

it("leaves everything typed in a field of its own to the field", () => {
  const root = document.createElement("div");
  const [text, field] = [
    document.createElement("textarea"),
    document.createElement("input"),
  ];
  root.append(text, field);
  const target = {
    mode: "normal",
    awaitsChar: false,
    handleKey: vi.fn(),
    handleCommit: vi.fn(),
  };
  const heard = listenInput({
    root,
    target: target as unknown as InputTarget,
    insert: {} as InsertPrimitives,
    optionIsMeta: () => false,
    passThrough: (event) => event.target === field,
    clipboardText: () => "",
  });
  const type = (at: HTMLElement) => {
    at.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", code: "KeyW", bubbles: true }),
    );
    at.dispatchEvent(
      new InputEvent("input", {
        inputType: "insertText",
        data: "w",
        bubbles: true,
      }),
    );
    at.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    at.dispatchEvent(
      new CompositionEvent("compositionend", { data: "語", bubbles: true }),
    );
  };
  type(field);
  expect(target.handleKey).not.toHaveBeenCalled();
  expect(target.handleCommit).not.toHaveBeenCalled();
  type(text);
  expect(target.handleKey).toHaveBeenCalledWith("w");
  expect(target.handleCommit).toHaveBeenCalledWith("語");
  // Its words are let go of as the focus leaves: nothing of them is typed.
  target.handleCommit.mockClear();
  text.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  text.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  expect(target.handleCommit).not.toHaveBeenCalled();
  heard.dispose();
});
