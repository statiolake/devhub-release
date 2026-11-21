// @vitest-environment jsdom

/** The Tokens tab's API month: spend (never a balance), the limit less it, and DevHub's own API-billed requests. */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiMonthWire, TokenReportWire } from "../ipc/tokenUsage";
import { fixtureReport } from "../main/cli/tell/tokensTestKit";
import { ApiMonth, ExtraUsageMonth } from "./TokensView";

afterEach(cleanup);

function withApi(api: ApiMonthWire): TokenReportWire {
  const report = fixtureReport();
  return { ...report, api };
}

describe("the API month", () => {
  it("shows this month's spend and the limit less it, said as spend, not a balance", () => {
    const report = fixtureReport();
    render(
      <ApiMonth
        report={withApi({
          from: report.takenAt - 1_000,
          credit: {
            kind: "spend",
            spendUsd: 12.5,
            limitUsd: 50,
            remainingUsd: 37.5,
            readAt: report.takenAt,
          },
          devhub: { ...report.totals, total: 2_000_000, cost: 3.25 },
        })}
      />,
    );
    expect(screen.getByText("API spend this month")).toBeInTheDocument();
    expect(screen.getByText("$12.50")).toBeInTheDocument();
    expect(screen.getByText("Remaining of limit")).toBeInTheDocument();
    expect(screen.getByText("$37.50")).toBeInTheDocument();
    expect(screen.getByText("$3.25")).toBeInTheDocument();
    expect(screen.getByText(/not a balance/u)).toBeInTheDocument();
  });

  it("says why there is no figure when it cannot be obtained", () => {
    const report = fixtureReport();
    render(
      <ApiMonth
        report={withApi({
          from: report.takenAt - 1_000,
          credit: { kind: "unavailable", why: "no Admin API key is named" },
          devhub: report.totals,
        })}
      />,
    );
    expect(
      screen.getByText(/No spend figure: no Admin API key is named/u),
    ).toBeInTheDocument();
    expect(screen.queryByText("Remaining of limit")).toBeNull();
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
    expect(screen.getByText("Extra usage this month")).toBeInTheDocument();
    expect(screen.getByText("$27.14")).toBeInTheDocument();
    expect(screen.getByText("$100.00")).toBeInTheDocument();
    expect(screen.getByText("$72.86")).toBeInTheDocument();
    expect(
      screen.getByText(/from Anthropic's usage endpoint/u),
    ).toBeInTheDocument();
    expect(screen.getByText(/not the Console's API/u)).toBeInTheDocument();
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
    expect(screen.getByText("none set")).toBeInTheDocument();
    expect(screen.getByText(/off or used up/u)).toBeInTheDocument();
  });
});
