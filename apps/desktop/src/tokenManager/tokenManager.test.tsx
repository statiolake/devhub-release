// @vitest-environment jsdom

/**
 * The Token Manager page: the totals, the table sorted and folded, the range
 * and the grouping — drawn from a report, asked for again while visible.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenManagerApi } from "../ipc/tokenManager";
import { TokenManagerApp } from "./TokenManagerApp";
import { reportUnhandled } from "../shell/failure";
import { TOKENS_REFRESH_MS } from "./TokensView";
import { inputParts, visibleTokenRows } from "./tokenRows";
import { fixtureReport } from "../main/cli/tell/tokensTestKit";

function client(): TokenManagerApi & {
  [K in keyof TokenManagerApi]: ReturnType<typeof vi.fn>;
} {
  return {
    tokens: vi.fn(() => Promise.resolve(fixtureReport())),
    copyTokens: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
  } as never;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function tokens(api = client()) {
  render(<TokenManagerApp client={api} />);
  const grid = await screen.findByRole("treegrid", { name: "トークン" });
  return { api, grid };
}

describe("the input bar's parts", () => {
  const totals = {
    ...fixtureReport().totals,
    input: 100,
    cacheRead: 1000,
    cacheWrite5m: 200,
    cacheWrite1h: 100,
    // Reads at a tenth (one model) and a fifth (another): 300 + 100.
    weightedParts: {
      input: 100,
      cacheRead: 40,
      cacheWrite5m: 250,
      cacheWrite1h: 200,
    },
    weightedInput: 590,
  };

  it("shares raw tokens without cache", () => {
    const parts = inputParts(totals, "raw");
    expect(parts.map((part) => part.amount)).toEqual([100, 1000, 200, 100]);
    expect(parts.map((part) => part.share)).toEqual([
      100 / 1400,
      1000 / 1400,
      200 / 1400,
      100 / 1400,
    ]);
  });

  it("shares the weighted input cache-aware", () => {
    const parts = inputParts(totals, "weighted");
    expect(parts.map((part) => part.amount)).toEqual([100, 40, 250, 200]);
    expect(parts.map((part) => part.share)).toEqual([
      100 / 590,
      40 / 590,
      250 / 590,
      200 / 590,
    ]);
  });

  it("is empty, not NaN, with no input", () => {
    const none = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
    expect(
      inputParts({ ...totals, ...none, weightedParts: none }, "weighted").map(
        (part) => part.share,
      ),
    ).toEqual([0, 0, 0, 0]);
  });
});

describe("the Token Manager", () => {
  it("says what this page let go of, in this window", async () => {
    await tokens();
    act(() => {
      reportUnhandled(new Error("a listener threw"));
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "a listener threw",
    );
  });

  it("asks for Claude's 5-hour window by Agent, and draws the totals and rows", async () => {
    const { api, grid } = await tokens();
    expect(api.tokens).toHaveBeenLastCalledWith({
      range: "window5h",
      by: "agent",
    });
    const totals = screen.getByRole("region", { name: "トークンの合計" });
    expect(within(totals).getByText("39.6K")).toBeInTheDocument();
    const rows = within(grid).getAllByRole("row").slice(1);
    expect(
      rows.map((one) => one.querySelector(".tm-label")?.textContent),
    ).toEqual(["Builder", "api"]);
    expect(within(rows[0]!).getByText("27.1K")).toBeInTheDocument();
  });

  it("switches to the cache-aware view without asking again, and says the cost is an estimate", async () => {
    const { api } = await tokens();
    const asked = api.tokens.mock.calls.length;
    fireEvent.click(screen.getByRole("radio", { name: "キャッシュ考慮" }));
    expect(
      screen.getByRole("columnheader", { name: "見積もり費用" }),
    ).toHaveAttribute("aria-sort", "descending");
    expect(
      screen.getByText(/Claude プランではこの額は請求されず/u),
    ).toBeInTheDocument();
    expect(screen.getAllByText("$0.07").length).toBeGreaterThan(0);
    expect(api.tokens.mock.calls.length).toBe(asked);
  });

  it("draws the input bar raw without cache and weighted cache-aware", async () => {
    await tokens();
    const totals = screen.getByRole("region", { name: "トークンの合計" });
    const widths = () =>
      [...totals.querySelectorAll<HTMLElement>(".tk-input [data-part]")].map(
        (one) => [one.dataset.part, one.style.width],
      );
    const report = fixtureReport();
    const asShown = (view: "raw" | "weighted") =>
      inputParts(report.totals, view)
        .filter((part) => part.amount > 0)
        .map((part) => [part.key, `${(part.share * 100).toFixed(2)}%`]);
    expect(widths()).toEqual(asShown("raw"));
    fireEvent.click(screen.getByRole("radio", { name: "キャッシュ考慮" }));
    expect(widths()).toEqual(asShown("weighted"));
    expect(asShown("weighted")).not.toEqual(asShown("raw"));
  });

  it("is walked and opened from the keyboard", async () => {
    const { grid } = await tokens();
    grid.focus();
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(grid).toHaveAttribute("aria-activedescendant", "tk-row-agent:a1");
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(within(grid).getByText("Survey the parser")).toBeInTheDocument();
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    expect(within(grid).queryByText("Survey the parser")).toBeNull();
  });

  it("moves the range and the grouping with the arrow keys", async () => {
    const { api } = await tokens();
    const range = screen.getByRole("radiogroup", { name: "期間" });
    fireEvent.keyDown(range, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "今日" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.tokens).toHaveBeenLastCalledWith({
      range: "today",
      by: "agent",
    });
    fireEvent.click(screen.getByRole("radio", { name: "タスク" }));
    expect(api.tokens).toHaveBeenLastCalledWith({ range: "today", by: "task" });
  });

  it("sorts by a column heading, again for the other way", async () => {
    const { grid } = await tokens();
    const output = screen.getByRole("button", { name: "出力" });
    fireEvent.click(output);
    fireEvent.click(output);
    expect(output.parentElement).toHaveAttribute("aria-sort", "ascending");
    const rows = within(grid).getAllByRole("row").slice(1);
    expect(rows[0]!.querySelector(".tm-label")?.textContent).toBe("api");
  });

  it("asks again while shown", async () => {
    const { api } = await tokens();
    const asked = api.tokens.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOKENS_REFRESH_MS + 10);
    });
    expect(api.tokens.mock.calls.length).toBe(asked + 1);
  });

  it("closes on Escape in the table", async () => {
    const { api, grid } = await tokens();
    fireEvent.keyDown(grid, { key: "Escape" });
    expect(api.close).toHaveBeenCalled();
  });

  it("says a failed report, and keeps saying it until dismissed", async () => {
    const api = client();
    api.tokens.mockRejectedValue(new Error("no transcripts"));
    render(<TokenManagerApp client={api} />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "トランスクリプトを読み取れませんでした: no transcripts",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOKENS_REFRESH_MS + 10);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("copies the table as the CLI prints it, in the view shown", async () => {
    const { api } = await tokens();
    fireEvent.click(screen.getByRole("radio", { name: "キャッシュ考慮" }));
    fireEvent.click(screen.getByRole("button", { name: "表をコピー" }));
    expect(api.copyTokens).toHaveBeenCalledWith(
      { range: "window5h", by: "agent" },
      "weighted",
    );
  });

  it("folds every row until opened, children sorted as their parents", () => {
    const report = fixtureReport();
    const sort = { key: "total" as const, ascending: false };
    expect(
      visibleTokenRows(report.rows, "raw", sort, new Set()).map(
        (one) => one.row.label,
      ),
    ).toEqual(["Builder", "api"]);
    expect(
      visibleTokenRows(report.rows, "raw", sort, new Set(["agent:a1"])).map(
        (one) => [one.row.label, one.depth],
      ),
    ).toEqual([
      ["Builder", 0],
      ["Survey the parser", 1],
      ["Main conversation", 1],
      ["Subagent inline1", 1],
      ["api", 0],
    ]);
  });
});
