// @vitest-environment jsdom

/**
 * The question Claude's 5-hour limit asks (`[claude] api_switch_five_hour =
 * "ask"`): 「API で続ける」 and 「待つ」 are ordinary buttons, reachable with
 * Tab and pressed from the keyboard, and one answer covers every Agent.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiAskBanner } from "./ConversationPane";
import { ON_SDK_TERMINAL } from "./AgentFailure";

afterEach(cleanup);

describe("the 5-hour limit's question", () => {
  it("offers both answers as keyboard-reachable buttons, and says how many Agents it covers", () => {
    const answer = vi.fn();
    render(
      <ApiAskBanner
        ask={{
          resetsAt: Date.UTC(2026, 10, 21, 15, 0),
          agents: ["a", "b", "c"],
        }}
        answer={answer}
      />,
    );
    const api = screen.getByRole("button", { name: "API で続ける" });
    const wait = screen.getByRole("button", { name: "待つ" });
    expect(api.tabIndex).toBe(0);
    expect(wait.tabIndex).toBe(0);
    expect(screen.getByRole("group")).toHaveTextContent(
      "ほかのエージェント 2 件にも適用",
    );
    api.focus();
    expect(document.activeElement).toBe(api);
    fireEvent.click(api);
    fireEvent.click(wait);
    expect(answer.mock.calls).toEqual([["api"], ["wait"]]);
  });

  it("offers no 「API で続ける」 without a key, and says how to add one", () => {
    render(
      <ApiAskBanner
        ask={{
          agents: ["a"],
          noKey: {
            hint: "pbpaste | devhub --tell secrets set anthropic-api-key",
          },
        }}
        answer={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "API で続ける" })).toBeNull();
    expect(screen.getByRole("button", { name: "待つ" })).toBeInTheDocument();
    expect(screen.getByRole("group")).toHaveTextContent(
      "API キーが登録されていない",
    );
    expect(screen.getByRole("group")).toHaveTextContent(
      "pbpaste | devhub --tell secrets set anthropic-api-key",
    );
  });

  it("says why the terminal is not offered on the API key", () => {
    expect(ON_SDK_TERMINAL).toMatch(/サブスクリプション/u);
  });
});
