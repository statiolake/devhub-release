// @vitest-environment jsdom

/** Which surface's question `focus_question` goes to, and what main is told of it. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerRegion, resetKeyboardForTests } from "./keyboard";
import type { KeyboardPlacementWire } from "../../ipc/window";
import { installQuestions, registerQuestion } from "./questionHere";
import { pageKeyboard } from "./keyboard.testKit.js";
import { aPageId } from "../../model/ids.testKit.js";
import { agentPane } from "../conversation/windowPane.testKit.js";

let place: (placement: KeyboardPlacementWire) => void;
let press: () => void;
const questionHere = vi.fn();
let ends: (() => void)[] = [];

const identity = (id: string) => agentPane(aPageId(id));
function page(id: string): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(registerRegion(identity(id), element));
  return element;
}
const on = (id: string, sequence: number) =>
  place({ identity: identity(id), sequence });

beforeEach(() => {
  questionHere.mockClear();
  ends = [
    pageKeyboard({
      onPlaceKeyboard: (listener) => {
        place = listener;
        return () => undefined;
      },
    }),
    installQuestions({
      onFocusQuestion: (listener) => {
        press = () => listener(undefined);
        return () => undefined;
      },
      questionHere,
    }),
  ];
});
afterEach(() => {
  for (const end of ends) end();
  resetKeyboardForTests();
  document.body.replaceChildren();
});

it("is the one in the pane with the keyboard, and main hears whether there is one", async () => {
  const [a, b] = [page("a"), page("b")];
  const [goA, goB] = [vi.fn(), vi.fn()];
  const answered = registerQuestion({ element: () => a, go: goA });
  ends.push(registerQuestion({ element: () => b, go: goB }));
  on("a", 1);
  expect(questionHere).toHaveBeenLastCalledWith(true);
  press();
  expect(goA).toHaveBeenCalledOnce();
  answered();
  await vi.waitFor(() => expect(questionHere).toHaveBeenLastCalledWith(false));
  on("b", 2);
  expect(questionHere).toHaveBeenLastCalledWith(true);
  press();
  expect(goB).toHaveBeenCalledOnce();
  expect(goA).toHaveBeenCalledOnce();
});
