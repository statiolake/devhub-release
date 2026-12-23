// @vitest-environment jsdom

/** The Tokens tab's API month: spend (never a balance), the limit less it, and DevHub's own API-billed requests. */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiMonthWire, TokenReportWire } from "../ipc/tokenUsage";
import { fixtureReport } from "../main/cli/tell/tokens.testKit";
import { ApiMonth, ExtraUsageMonth } from "./TokensView";

afterEach(cleanup);

function withApi(api: ApiMonthWire): TokenReportWire {
  const report = fixtureReport();
  return { ...report, api };
}

describe("the API month", () => {
  it("shows DevHub's tracked spend and the limit less it, said as DevHub's own, not a balance", () => {
    const report = fixtureReport();
    render(
      <ApiMonth
        report={withApi({
          from: report.takenAt - 1_000,
          credit: {
            from: report.takenAt - 1_000,
            spendUsd: 12.5,
            countedUsd: 12.5,
            limitUsd: 50,
            remainingUsd: 37.5,
          },
          devhub: { ...report.totals, total: 2_000_000, cost: 12.5 },
        })}
      />,
    );
    expect(screen.getByText("今月の API（DevHub）")).toBeInTheDocument();
    expect(screen.getByText("~$12.50")).toBeInTheDocument();
    expect(screen.getByText("上限までの残り")).toBeInTheDocument();
    expect(screen.getByText("$37.50")).toBeInTheDocument();
    expect(
      screen.getByText(/ほかでのキーの使用は含まない。残高ではない/u),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Admin|Console API/u);
  });

  it("says when the API refused for want of credit, and hides the limit at $0", () => {
    const report = fixtureReport();
    render(
      <ApiMonth
        report={withApi({
          from: report.takenAt - 1_000,
          credit: {
            from: report.takenAt - 1_000,
            spendUsd: 4,
            countedUsd: 4,
            limitUsd: 0,
            remainingUsd: -4,
            exhausted: { at: report.takenAt - 500 },
          },
          devhub: report.totals,
        })}
      />,
    );
    expect(
      screen.getByText(/クレジット残高が不足している/u),
    ).toBeInTheDocument();
    expect(screen.queryByText("上限までの残り")).toBeNull();
  });

  it("marks the spend as without a model with no price, and says what is left counts it at the dearest", () => {
    const report = fixtureReport();
    render(
      <ApiMonth
        report={withApi({
          from: report.takenAt - 1_000,
          credit: {
            from: report.takenAt - 1_000,
            spendUsd: 12.5,
            countedUsd: 20,
            limitUsd: 50,
            remainingUsd: 30,
            unpricedModels: ["claude-opus-5-99"],
          },
          devhub: report.totals,
        })}
      />,
    );
    expect(screen.getByText("~$12.50+")).toBeInTheDocument();
    expect(screen.getByText("$30.00")).toBeInTheDocument();
    expect(
      screen.getByText(/価格のない claude-opus-5-99 は最も高い価格で計算/u),
    ).toBeInTheDocument();
  });
});

describe("the extra usage month", () => {
  it("shows used / limit (remaining), labelled as the plan's extra usage from Anthropic", () => {
    const report = fixtureReport();
    render(
      <ExtraUsageMonth
        report={{
          ...report,
          extraUsage: {
            enabled: true,
            monthlyLimit: 10_000,
            used: 2_714,
            utilization: 27,
            currency: "USD",
            readAt: report.takenAt,
          },
        }}
      />,
    );
    expect(screen.getByText("今月の Extra usage")).toBeInTheDocument();
    expect(screen.getByText("$27.14")).toBeInTheDocument();
    expect(screen.getByText("$100.00")).toBeInTheDocument();
    expect(screen.getByText("$72.86")).toBeInTheDocument();
    expect(
      screen.getByText(/Anthropic\s*の使用量エンドポイントから取得/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Console の API クレジットではない/u),
    ).toBeInTheDocument();
  });

  it("says when no limit is set, and when it is off", () => {
    const report = fixtureReport();
    render(
      <ExtraUsageMonth
        report={{
          ...report,
          extraUsage: { enabled: false, used: 0, readAt: report.takenAt },
        }}
      />,
    );
    expect(screen.getByText("未設定")).toBeInTheDocument();
    expect(screen.getByText(/オフまたは使い切り/u)).toBeInTheDocument();
  });
});
