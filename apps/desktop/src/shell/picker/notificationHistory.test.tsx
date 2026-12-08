// @vitest-environment jsdom

/**
 * The notification history as the person meets it: the toasts this run,
 * newest first as main sent the rows — what each said, when, and what
 * choosing it does — with no sentence above them, and every row answering
 * when chosen.
 */

import { readFileSync } from "node:fs";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { NotificationHistoryRowWire } from "../../ipc/contract";
import { NotificationHistorySheet } from "./NotificationHistorySheet";

beforeAll(() => {
  // jsdom lays nothing out; keeping a row in view is not this file's subject.
  Element.prototype.scrollIntoView = () => {};
});

afterEach(cleanup);

const ROWS: readonly NotificationHistoryRowWire[] = [
  {
    message: "DevHub could not save.",
    detail: "たった今 · disk full",
    target: "再試行",
  },
  {
    message: "`gh` is not on the PATH.",
    detail: "5 分前",
  },
];

function rows(): HTMLElement[] {
  return screen.getAllByRole("option");
}

describe("the notification history", () => {
  it("lists the toasts newest first: the message, when, and what choosing it does", () => {
    render(<NotificationHistorySheet rows={ROWS} onDismiss={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/通知履歴/);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent("DevHub could not save.");
    expect(rows()[0]).toHaveTextContent("たった今 · disk full");
    expect(rows()[0]).toHaveTextContent("再試行");
    expect(rows()[1]).toHaveTextContent("`gh` is not on the PATH.");
    expect(rows()[1]).toHaveTextContent("5 分前");
    expect(rows()[1]).not.toHaveTextContent("再試行");
  });

  it("has no sentence above the rows, and no New marks", () => {
    render(<NotificationHistorySheet rows={ROWS} onDismiss={() => {}} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toHaveTextContent("DevHub が送った通知");
    expect(dialog).not.toHaveTextContent("選ぶとその対象に移動します");
    expect(dialog).not.toHaveTextContent("新着");
    expect(dialog).not.toHaveAttribute("aria-describedby");
  });

  it("answers with the chosen row's index, whether it offers an action or not", () => {
    const onDismiss = vi.fn();
    render(<NotificationHistorySheet rows={ROWS} onDismiss={onDismiss} />);
    fireEvent.click(within(rows()[0]!).getByText("DevHub could not save."));
    expect(onDismiss).toHaveBeenCalledWith(0);
    cleanup();
    const second = vi.fn();
    render(<NotificationHistorySheet rows={ROWS} onDismiss={second} />);
    fireEvent.click(within(rows()[1]!).getByText("`gh` is not on the PATH."));
    expect(second).toHaveBeenCalledWith(1);
  });

  it("drops from the bell as a popover pointing at it, and closes on a click outside or Escape", () => {
    const onDismiss = vi.fn();
    const bell = { x: 900, y: 6, width: 28, height: 26 };
    render(
      <NotificationHistorySheet
        rows={ROWS}
        anchor={bell}
        onDismiss={onDismiss}
      />,
    );
    const popover = screen.getByRole("dialog");
    expect(popover).toHaveAccessibleName(/通知履歴/);
    expect(popover).toHaveClass("is-popover");
    const scrim = popover.parentElement!;
    expect(scrim).toHaveClass("is-popover");
    // Laid by the bell's middle and foot; the arrow is drawn over its edge.
    expect(scrim.style.getPropertyValue("--anchor-x")).toBe("914px");
    expect(scrim.style.getPropertyValue("--anchor-bottom")).toBe("32px");
    expect(scrim.querySelector(".picker-popover-arrow")).not.toBeNull();
    // The same control as every list: the keys reach the rows.
    expect(screen.getByRole("textbox")).toHaveFocus();
    fireEvent.keyDown(popover, { key: "ArrowDown" });
    fireEvent.keyDown(popover, { key: "Enter" });
    expect(onDismiss).toHaveBeenLastCalledWith(1);
    cleanup();

    const outside = vi.fn();
    render(
      <NotificationHistorySheet
        rows={ROWS}
        anchor={bell}
        onDismiss={outside}
      />,
    );
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(outside).toHaveBeenCalledWith();
    cleanup();

    const escape = vi.fn();
    render(
      <NotificationHistorySheet rows={ROWS} anchor={bell} onDismiss={escape} />,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(escape).toHaveBeenCalledWith();
  });

  it("draws no dim of its own around the popover", () => {
    // The scrim is portalled to the body, out of reach of the picker page's
    // `#root .mac-scrim` rule, and paints the sheet's dim unless the popover
    // clears it: seen in a simulated run as the whole window greyed around
    // the bubble. jsdom does not cascade, so the rule itself is read.
    const css = readFileSync("src/shell/styles/macos.css", "utf8");
    const rule = /\.mac-scrim\.is-popover \{([^}]*)\}/.exec(css)?.[1];
    expect(rule).toMatch(/background: transparent;/);
  });

  it("is a sheet like every other list when there is no bell to point at", () => {
    render(<NotificationHistorySheet rows={ROWS} onDismiss={() => {}} />);
    const sheet = screen.getByRole("dialog");
    expect(sheet).not.toHaveClass("is-popover");
    expect(
      sheet.parentElement!.querySelector(".picker-popover-arrow"),
    ).toBeNull();
  });

  it("says so when nothing has been shown", () => {
    render(<NotificationHistorySheet rows={[]} onDismiss={() => {}} />);
    expect(screen.getByText("通知はありません。")).toBeInTheDocument();
  });
});
