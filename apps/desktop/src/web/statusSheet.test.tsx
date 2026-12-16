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
import {
  browserModeItem,
  browserUsersOf,
  terminalAccessItem,
} from "../shell/statusBar/agentAccess";
import { StatusSheet } from "./StatusSheet";

afterEach(() => {
  cleanup();
  resetStatus();
});

/** A pointer event as a finger raises it, at `y`. */
function finger(type: string, y: number): void {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: y,
  });
  Object.defineProperty(event, "pointerId", { value: 1 });
  act(() => {
    window.dispatchEvent(event);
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

  it("makes the Workspace's switches usable: one press chooses", () => {
    const terminal = vi.fn();
    const browser = vi.fn();
    registerStatus("p", [
      terminalAccessItem("text", terminal, 2),
      browserModeItem("full", browser, 3),
    ]);
    render(<StatusSheet page="p" />);
    fireEvent.click(screen.getByRole("button", { name: /ステータス/u }));
    const terminals = screen.getByRole("radiogroup", {
      name: /ターミナルでエージェントができること/u,
    });
    fireEvent.click(
      terminals.querySelector<HTMLElement>('[data-choice="off"]')!,
    );
    expect(terminal).toHaveBeenCalledExactlyOnceWith("off");
    const browsers = screen.getByRole("radiogroup", {
      name: /ブラウザでエージェントができること/u,
    });
    fireEvent.click(
      browsers.querySelector<HTMLElement>('[data-choice="off"]')!,
    );
    expect(browser).toHaveBeenCalledExactlyOnceWith("off");
  });

  it("says under the browser's switch which Agents are using it", () => {
    registerStatus("p", [
      browserModeItem("secret", vi.fn(), 3, ["Claude 2", "Codex"]),
    ]);
    render(<StatusSheet page="p" />);
    fireEvent.click(screen.getByRole("button", { name: /ステータス/u }));
    expect(screen.getByText(/使用中: Claude 2、Codex。/u)).toBeVisible();
    expect(
      browserUsersOf(
        { "browser:3": "a2", "terminal:t1": "a1", "browser:4": "a2" },
        [
          { id: "a1", displayName: "Claude" },
          { id: "a2", displayName: "Claude 2" },
        ],
      ),
    ).toEqual(["Claude 2"]);
    expect(browserUsersOf(undefined, [])).toEqual([]);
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
    fireEvent.click(document.querySelector(".web-sheet-backdrop")!);
    expect(screen.queryByRole("dialog")).toBeNull();
    // A swipe that starts above the edge is the page's own.
    finger("pointerdown", foot - 200);
    finger("pointermove", foot - 300);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
