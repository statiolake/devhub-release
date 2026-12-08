// @vitest-environment jsdom

/**
 * The band over a managed Agent's conversation (`DirectTalkBanner`): the
 * direct-mode switch alone (no note restating it, #164). Its layout: `directBannerLayout.test.ts`.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectTalkBanner } from "./ConversationPane";

afterEach(cleanup);

describe("DirectTalkBanner", () => {
  it("is the switch alone, off", () => {
    const { container } = render(
      <DirectTalkBanner direct={false} toggle={() => {}} />,
    );
    expect(container.querySelector(".conversation-direct")).toHaveTextContent(
      /^Orchestrator の指示を保留$/u,
    );
    const toggle = screen.getByRole("switch", {
      name: "Orchestrator の指示を保留",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle.getAttribute("title")).toMatch(/直接入力すると自動でオン/u);
  });

  it("shows direct talk on by its switch, and switches it off", () => {
    const toggle = vi.fn();
    const { container } = render(<DirectTalkBanner direct toggle={toggle} />);
    expect(container.querySelector(".conversation-direct")).toHaveAttribute(
      "data-direct",
      "true",
    );
    const button = screen.getByRole("switch");
    expect(button).toHaveAttribute("aria-checked", "true");
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledWith(false);
  });
});
