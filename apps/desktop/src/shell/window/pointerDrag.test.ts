// @vitest-environment jsdom

/**
 * A press that may be a click or a drag (`followDrag`): what it is, and what
 * becomes of the click it ends in.
 */

import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { followDrag, takesHold } from "./pointerDrag";

const pressed = vi.fn();
const moved = vi.fn();
const ended = vi.fn();
let button: HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  button = document.createElement("button");
  // jsdom has no pointer capture.
  button.setPointerCapture = () => undefined;
  button.hasPointerCapture = () => false;
  button.addEventListener("click", pressed);
  button.addEventListener("pointerdown", (event) => {
    followDrag(event, { on: button, moved, ended });
  });
  document.body.append(button);
});

afterEach(() => {
  button.remove();
});

const down = () =>
  fireEvent.pointerDown(button, {
    button: 0,
    clientX: 10,
    clientY: 10,
    pointerId: 1,
  });
const to = (clientX: number) =>
  fireEvent.pointerMove(button, {
    buttons: 1,
    clientX,
    clientY: 10,
    pointerId: 1,
  });
const up = () => fireEvent.pointerUp(button, { pointerId: 1 });

it("a press that drifts is a click, and nothing hears it move", () => {
  down();
  to(12);
  up();
  fireEvent.click(button);
  expect(moved).not.toHaveBeenCalled();
  expect(ended).toHaveBeenCalledWith("let-go", false);
  expect(pressed).toHaveBeenCalledTimes(1);
});

it("the click a drag ends in presses nothing, and the one after it does", () => {
  down();
  to(40);
  to(11);
  up();
  fireEvent.click(button, { detail: 1 });
  expect(moved).toHaveBeenCalledTimes(2);
  expect(ended).toHaveBeenCalledWith("let-go", true);
  expect(pressed).not.toHaveBeenCalled();
  fireEvent.click(button, { detail: 1 });
  expect(pressed).toHaveBeenCalledTimes(1);
});

it("a click no pointer made is not the drag's: a key presses at once", () => {
  down();
  to(40);
  up();
  fireEvent.click(button);
  expect(pressed).toHaveBeenCalledTimes(1);
});

it("a drag given up with the button still down presses nothing as it comes up", () => {
  down();
  to(40);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(ended).toHaveBeenCalledWith("given-up", true);
  up();
  fireEvent.click(button, { detail: 1 });
  expect(pressed).not.toHaveBeenCalled();
});

it("a drag given up whose release is never heard takes no click of the next press", () => {
  down();
  to(40);
  fireEvent.keyDown(document.body, { key: "Escape" });
  down();
  up();
  fireEvent.click(button, { detail: 1 });
  expect(pressed).toHaveBeenCalledTimes(1);
});

it("a press takes hold with the main button of the pointer that leads", () => {
  const press = { button: 0, isPrimary: true, ctrlKey: false };
  expect(takesHold(press)).toBe(true);
  expect(takesHold({ ...press, button: 2 })).toBe(false);
  expect(takesHold({ ...press, isPrimary: false })).toBe(false);
});
