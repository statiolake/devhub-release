// @vitest-environment jsdom

/**
 * The status bar on the phone (`StatusSheet.tsx`, `docs/web-ui.md`, "The
 * status sheet"): the items the pane registered, stacked in a sheet a
 * swipe up from the foot or the handle opens, each usable there.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  registerStatus,
  resetStatus,
  type StatusItem,
} from "../shell/statusBar/registry";
import { agentGrantsItem } from "../shell/statusBar/agentAccess";
import { StatusSheet } from "./StatusSheet";

afterEach(() => {
  cleanup();
  resetStatus();
});

/** A pointer event as a finger raises it, at `y`, on `at`. */
function finger(type: string, y: number, at: EventTarget = window): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: y,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  act(() => {
    at.dispatchEvent(event);
  });
}

describe("the phone's status sheet", () => {
  it("lists the pane's items, the left side first, each with its tooltip said", () => {
    const hold = vi.fn();
    const items: StatusItem[] = [
      {
        id: "conversation.direct",
        side: "right",
        order: 1,
        text: "直接会話モード",
        on: false,
        tooltip:
          "直接会話モード: 直接入力すると自動でオンになり、Orchestrator からの指示を保留する。",
        press: hold,
      },
      {
        id: "mode",
        side: "left",
        order: 0,
        text: "ノーマル",
        tooltip: "モード",
      },
    ];
    registerStatus("phone:agent:A1", items);
    render(<StatusSheet page="phone:agent:A1" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /ステータス/u }));
    const rows = [
      ...document.querySelectorAll<HTMLElement>(".web-status-item"),
    ].map((one) => one.dataset["item"]);
    expect(rows).toEqual(["mode", "conversation.direct"]);
    expect(
      screen.getByText(
        "直接会話モード: 直接入力すると自動でオンになり、Orchestrator からの指示を保留する。",
      ),
    ).toBeInTheDocument();
    const toggle = screen.getByRole("switch");
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(hold).toHaveBeenCalledTimes(1);
  });

  it("makes the switches usable: the grants' card checks a grant", () => {
    const browser = vi.fn();
    registerStatus("p", [
      agentGrantsItem("Claude", { on: [], here: [] }, browser, 3, false, [
        "full_session",
        "private",
      ]),
    ]);
    render(<StatusSheet page="p" />);
    fireEvent.click(screen.getByRole("button", { name: /ステータス/u }));
    expect(screen.getByText(/^Claude に許可していること/u)).toBeVisible();
    const item = document.querySelector('[data-item="agent-access.grants"]')!;
    fireEvent.click(item.querySelector("button[aria-expanded]")!);
    const rows = [...item.querySelectorAll('[role="menuitemcheckbox"]')];
    // The phone sets the containers only, as before grants were per Agent.
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Full Session",
      "プライベート",
    ]);
    fireEvent.click(rows[1]!);
    expect(browser).toHaveBeenCalledExactlyOnceWith("private", true);
  });

  it("opens on a swipe up from the bottom edge, and closes on the scrim", () => {
    registerStatus("p", [
      { id: "x", side: "left", order: 0, text: "x", tooltip: "x" },
    ]);
    render(<StatusSheet page="p" />);
    const foot = window.innerHeight - 4;
    finger("pointerdown", foot);
    finger("pointermove", foot - 8);
    expect(screen.queryByRole("dialog")).toBeNull();
    finger("pointermove", foot - 40);
    expect(screen.getByRole("dialog", { name: "ステータス" })).toBeVisible();
    const around = document.querySelector(".web-sheet-backdrop")!;
    fireEvent.mouseDown(around);
    fireEvent.click(around);
    expect(screen.queryByRole("dialog")).toBeNull();
    // A swipe that starts above the edge is the page's own.
    finger("pointerdown", foot - 200);
    finger("pointermove", foot - 300);
    expect(screen.queryByRole("dialog")).toBeNull();
    // One on the handle opens it, wherever the handle is.
    const handle = screen.getByRole("button", { name: /ステータス/u });
    finger("pointerdown", foot - 200, handle);
    finger("pointermove", foot - 300, handle);
    expect(screen.getByRole("dialog", { name: "ステータス" })).toBeVisible();
  });

  it("takes the keys as it opens, and gives them back where they were on Escape", () => {
    registerStatus("p", [
      {
        id: "x",
        side: "left",
        order: 0,
        text: "x",
        tooltip: "x",
        press: vi.fn(),
      },
    ]);
    render(<StatusSheet page="p" />);
    const handle = screen.getByRole("button", { name: /ステータス/u });
    handle.focus();
    fireEvent.click(handle);
    const sheet = screen.getByRole("dialog", { name: "ステータス" });
    expect(sheet).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(handle).toHaveFocus();
  });
});
