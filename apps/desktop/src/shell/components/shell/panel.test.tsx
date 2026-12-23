// @vitest-environment jsdom

/**
 * A panel stands over the window and asks nothing: it takes the keys as it
 * opens, Escape and a press outside close it, and nothing under it dims.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Panel } from "./Panel";

afterEach(cleanup);

function open(onKeyDown?: () => void) {
  const onClose = vi.fn();
  render(
    <Panel
      name={{ labelledBy: "name" }}
      className="notice-history"
      onKeyDown={onKeyDown}
      onClose={onClose}
    >
      <h2 id="name">通知</h2>
      <button type="button">すべて消す</button>
    </Panel>,
  );
  return { onClose, panel: screen.getByRole("dialog", { name: "通知" }) };
}

describe("a panel", () => {
  it("takes the keys as it opens, and holds them off the panes", () => {
    const { panel } = open();
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(document.documentElement).toHaveAttribute("data-keys-off-panes");
    cleanup();
    expect(document.documentElement).not.toHaveAttribute("data-keys-off-panes");
  });

  it("closes on Escape, which is not its own keys'", () => {
    const keys = vi.fn();
    const { onClose, panel } = open(keys);
    fireEvent.keyDown(panel, { key: "ArrowDown" });
    expect(keys).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(keys).toHaveBeenCalledOnce();
  });

  it("closes on a press outside, not on one inside, and dims nothing", () => {
    const { onClose, panel } = open();
    fireEvent.mouseDown(screen.getByRole("button"));
    fireEvent.mouseDown(panel);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(panel.parentElement!);
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.querySelector(".mac-dialog-scrim")).toBeNull();
  });
});
