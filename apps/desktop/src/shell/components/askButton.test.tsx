// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AskButton } from "./AskButton";

afterEach(cleanup);

it("is busy from the press until it is answered, asks once meanwhile, keeps the keyboard, and hands over what failed", async () => {
  const answers: ((why?: Error) => void)[] = [];
  const ask = vi.fn(
    () =>
      new Promise<void>((done, refuse) => {
        answers.push((why) => (why === undefined ? done() : refuse(why)));
      }),
  );
  const failed = vi.fn();
  const row = vi.fn();
  render(
    <div onClick={row}>
      <AskButton ask={ask} failed={failed}>
        止める
      </AskButton>
    </div>,
  );
  const button = screen.getByRole("button", { name: "止める" });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toBeEnabled();
  expect(button).toHaveFocus();
  // The row it is in is not pressed.
  expect(row).not.toHaveBeenCalled();
  const why = new Error("no");
  await act(async () => {
    answers[0]!(why);
    await Promise.resolve();
  });
  expect(failed).toHaveBeenCalledWith(why);
  expect(button).not.toHaveAttribute("aria-busy");
  fireEvent.click(button);
  expect(ask).toHaveBeenCalledTimes(2);
});
