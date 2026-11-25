// @vitest-environment jsdom

/**
 * The band over a managed Agent's conversation (`DirectModeBanner`): a few
 * words and the direct-mode switch. Its layout: `directBannerLayout.test.ts`.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectModeBanner } from "./ConversationPane";

afterEach(cleanup);

describe("DirectModeBanner", () => {
  it("says it is managed, with a short switch", () => {
    render(<DirectModeBanner direct={false} toggle={() => {}} />);
    expect(
      screen.getByText(
        "このエージェントはオーケストレーターにより管理されています。",
      ),
    ).toBeInTheDocument();
    const toggle = screen.getByRole("switch", {
      name: "オーケストレーターからの指示を抑制する",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle.getAttribute("title")).toMatch(/エスカレーション/);
  });

  it("says direct mode is on, and switches it off", () => {
    const toggle = vi.fn();
    render(<DirectModeBanner direct toggle={toggle} />);
    expect(
      screen.getByText(
        "直接対話モード: オーケストレーターからの指示を止めています。",
      ),
    ).toBeInTheDocument();
    const button = screen.getByRole("switch");
    expect(button).toHaveAttribute("aria-checked", "true");
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledWith(false);
  });
});
