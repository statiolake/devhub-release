// @vitest-environment jsdom

/**
 * The notification history as the person meets it: newest first as main
 * sent the rows, the unseen ones marked New, a row whose target is gone
 * saying so plainly — and every row, gone or not, answering when chosen.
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
    title: "!7 Which branch?",
    detail: "Escalation · just now · Release: which branch?",
    unread: true,
  },
  {
    title: "Reviewer — app",
    detail: "Finished · 5 min ago · Finished: tests pass",
    unread: false,
    gone: "このエージェントは開いていません。",
  },
];

function rows(): HTMLElement[] {
  return screen.getAllByRole("option");
}

describe("the notification history", () => {
  it("lists the notifications newest first, the unseen marked New", () => {
    render(<NotificationHistorySheet rows={ROWS} onDismiss={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      /Notification History/,
    );
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent("!7 Which branch?");
    expect(rows()[0]).toHaveTextContent("New");
    expect(rows()[1]).toHaveTextContent("Reviewer — app");
    expect(rows()[1]).not.toHaveTextContent("New");
  });

  it("goes to what the chosen one was about, by its index", () => {
    const onDismiss = vi.fn();
    render(<NotificationHistorySheet rows={ROWS} onDismiss={onDismiss} />);
    fireEvent.click(within(rows()[0]!).getByText("!7 Which branch?"));
    expect(onDismiss).toHaveBeenCalledWith(0);
  });

  it("says plainly that a target is gone, and still answers when it is chosen", () => {
    const onDismiss = vi.fn();
    render(<NotificationHistorySheet rows={ROWS} onDismiss={onDismiss} />);
    expect(rows()[1]).toHaveTextContent("このエージェントは開いていません。");
    expect(rows()[1]).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(within(rows()[1]!).getByText("Reviewer — app"));
    expect(onDismiss).toHaveBeenCalledWith(1);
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
    expect(popover).toHaveAccessibleName(/Notification History/);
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

  it("says so when nothing has been sent", () => {
    render(<NotificationHistorySheet rows={[]} onDismiss={() => {}} />);
    expect(
      screen.getByText("DevHub has not sent any notification yet."),
    ).toBeInTheDocument();
  });
});
