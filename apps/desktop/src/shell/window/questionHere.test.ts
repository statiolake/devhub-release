// @vitest-environment jsdom

/** Which surface's question `focus_question` goes to, and what main is told of it. */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  installPageKeyboard,
  registerRegion,
  resetKeyboardForTests,
} from "./keyboard";
import type { KeyboardPlacementWire } from "../../ipc/window";
import { installQuestions, registerQuestion } from "./questionHere";

let place: (placement: KeyboardPlacementWire) => void;
let press: () => void;
const questionHere = vi.fn();
let ends: (() => void)[] = [];

const identity = (id: string) => ({
  kind: "page",
  workspaceId: "w",
  of: "agent",
  page: id,
});
function page(id: string): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  ends.push(registerRegion(identity(id) as never, element));
  return element;
}
const on = (id: string, sequence: number) =>
  place({ identity: identity(id), sequence } as never);

beforeEach(() => {
  questionHere.mockClear();
  ends = [
    installPageKeyboard({
      onPlaceKeyboard: (listener) => {
        place = listener;
        return () => undefined;
      },
      onBrowserPageFocus: () => () => undefined,
      documentTookKeys: () => undefined,
      contentFocused: () => undefined,
      keyboardLanded: () => undefined,
      keyboardChecked: () => undefined,
    }),
    installQuestions({
      onFocusQuestion: (listener) => {
        press = listener;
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
