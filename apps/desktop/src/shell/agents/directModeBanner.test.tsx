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
      screen.getByText("This agent is managed by the orchestrator."),
    ).toBeInTheDocument();
    const toggle = screen.getByRole("switch", {
      name: "Hold back the orchestrator’s instructions",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle.getAttribute("title")).toMatch(/escalation/);
  });

  it("says direct mode is on, and switches it off", () => {
    const toggle = vi.fn();
    render(<DirectModeBanner direct toggle={toggle} />);
    expect(
      screen.getByText(
        "Direct mode: instructions from the orchestrator are held back.",
      ),
    ).toBeInTheDocument();
    const button = screen.getByRole("switch");
    expect(button).toHaveAttribute("aria-checked", "true");
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledWith(false);
  });
});
