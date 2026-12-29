// @vitest-environment jsdom

/**
 * The notification history as the person meets it: the bell's float, every
 * notice this run newest first as main sent them, each with what the notice
 * had — its mark, its words, its buttons — and when.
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
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  historyPress,
  type NotificationHistoryEntry,
} from "../../model/notificationHistory";
import { NotificationHistory } from "./NotificationHistory";
import { readSheet } from "../../../test/sheet";
import { shellBridgeOf } from "../bridge.testKit.js";

afterEach(cleanup);

const ROWS: readonly NotificationHistoryEntry[] = [
  {
    id: 2,
    at: Date.now(),
    summary: "DevHub could not save.",
    detail: "disk full",
    level: "error",
    actions: [{ label: "設定を開く" }, { label: "再試行" }],
    unread: true,
  },
  {
    id: 1,
    at: Date.now() - 5 * 60_000,
    summary: "コピーしました: devhub://x",
    level: "info",
    actions: [],
    unread: false,
  },
];

function entries(): HTMLElement[] {
  return screen.getAllByRole("listitem");
}

describe("the notification history", () => {
  it("lists the notices newest first, each as it was: its mark, its words, its buttons, and when", () => {
    render(<NotificationHistory rows={ROWS} onDismiss={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveAccessibleName("通知履歴");
    expect(entries()).toHaveLength(2);
    const [failed, copied] = entries() as [HTMLElement, HTMLElement];
    expect(
      failed.querySelector(".toast-mark.mac-severity-error"),
    ).not.toBeNull();
    expect(failed.querySelector(".toast-summary")).toHaveTextContent(
      "DevHub could not save.",
    );
    expect(failed.querySelector(".toast-detail")).toHaveTextContent(
      "disk full",
    );
    // The same buttons in the same order: the notice's own answer last.
    expect(
      within(failed)
        .getAllByRole("button")
        .map((one) => one.textContent),
    ).toEqual(["設定を開く", "再試行"]);
    // The time is where the close was: an entry has no close.
    expect(failed.querySelector(".notice-history-when")).toHaveTextContent(
      "たった今",
    );
    expect(failed.querySelector(".toast-close")).toBeNull();
    expect(
      copied.querySelector(".toast-mark.mac-severity-info"),
    ).not.toBeNull();
    expect(copied).toHaveTextContent("コピーしました: devhub://x");
    expect(copied).toHaveTextContent("5 分前");
    expect(within(copied).queryAllByRole("button")).toEqual([]);
  });

  it("marks the unseen ones, for their summary's weight", () => {
    render(<NotificationHistory rows={ROWS} onDismiss={() => {}} />);
    expect(entries()[0]).toHaveAttribute("data-unread");
    expect(entries()[1]).not.toHaveAttribute("data-unread");
    const css = readFileSync("src/shell/styles/toast.css", "utf8");
    expect(css).toMatch(
      /\.notice-history-entry:not\(\[data-unread\]\) > \.toast-summary \{\s*font-weight: var\(--weight-regular\);/,
    );
  });

  it("a notice's button is pressed here as on the notice", () => {
    const onDismiss = vi.fn();
    render(<NotificationHistory rows={ROWS} onDismiss={onDismiss} />);
    fireEvent.click(
      within(entries()[0]!).getByRole("button", { name: "再試行" }),
    );
    expect(onDismiss).toHaveBeenCalledWith(historyPress(0, 1));
  });

  it("is not a list to choose from: pressing an entry's words does nothing", () => {
    const onDismiss = vi.fn();
    render(<NotificationHistory rows={ROWS} onDismiss={onDismiss} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("option")).toBeNull();
    fireEvent.click(screen.getByText("DevHub could not save."));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("has one control of its own, clear all, and none when there is nothing to clear", () => {
    const onDismiss = vi.fn();
    const runCommandLine = vi.fn(async () => null);
    window.devhub = shellBridgeOf({ runCommandLine });
    render(<NotificationHistory rows={ROWS} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "すべて消す" }));
    // Its command, and the history put away.
    expect(runCommandLine).toHaveBeenCalledExactlyOnceWith(
      "clear_notification_history",
    );
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith();
    window.devhub = undefined;
    cleanup();
    render(<NotificationHistory rows={[]} onDismiss={() => {}} />);
    expect(screen.queryByRole("button", { name: "すべて消す" })).toBeNull();
  });

  it("hangs under the bell as a float with no arrow, and closes on a press outside or Escape", () => {
    const bell = { x: 900, y: 6, width: 28, height: 26 };
    const outside = vi.fn();
    render(
      <NotificationHistory rows={ROWS} anchor={bell} onDismiss={outside} />,
    );
    const float = screen.getByRole("dialog");
    expect(float).toHaveClass("is-popover");
    const layer = float.parentElement!;
    expect(layer).toHaveClass("is-popover");
    // Laid by the bell's middle and foot.
    expect(layer.style.getPropertyValue("--anchor-x")).toBe("914px");
    expect(layer.style.getPropertyValue("--anchor-bottom")).toBe("32px");
    expect(layer.querySelector(".picker-popover-arrow")).toBeNull();
    // The keys are the float's, so Escape reaches it.
    expect(float).toHaveFocus();
    fireEvent.mouseDown(layer);
    expect(outside).toHaveBeenCalledWith();
    cleanup();

    const escape = vi.fn();
    render(
      <NotificationHistory rows={ROWS} anchor={bell} onDismiss={escape} />,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(escape).toHaveBeenCalledWith();
  });

  it("draws no dim of its own around the float", () => {
    // A float's layer is clear: only a dialog dims the window. jsdom does
    // not cascade, so the rule itself is read.
    const css = readSheet("src/shell/styles/macos.css");
    const rule = /\.picker-layer \{([^}]*)\}/.exec(css)?.[1];
    expect(rule).toBeDefined();
    expect(rule).not.toMatch(/background/);
  });

  it("hangs where every sheet does when there is no bell", () => {
    render(<NotificationHistory rows={ROWS} onDismiss={() => {}} />);
    expect(screen.getByRole("dialog")).not.toHaveClass("is-popover");
  });

  it("says so when nothing has been raised", () => {
    render(<NotificationHistory rows={[]} onDismiss={() => {}} />);
    expect(screen.getByText("通知はありません。")).toBeInTheDocument();
  });
});
