import { describe, expect, it } from "vitest";
import type { GitHubApiWire } from "../ipc/contract.js";
import {
  apiFailing,
  apiLimited,
  rateVerdict,
  rateWords,
} from "./githubBudget.js";

const HOUR = 3_600_000;
const T = Date.parse("2026-12-01T10:00:00Z");
const core = {
  resource: "core",
  limit: 5000,
  remaining: 4321,
  used: 679,
  resetAt: T + HOUR,
  readAt: T,
};
const iso = (at: number) => new Date(at).toISOString();

describe("what GitHub's rate limits leave", () => {
  it("is the reading, while the last requests were read and its window holds", () => {
    const api: GitHubApiWire = { lastAt: T, lastOkAt: T, rates: [core] };
    expect(rateVerdict(api, core, T + 1000)).toEqual({ kind: "live" });
    expect(rateWords(core, { kind: "live" }, iso)).toBe(
      `${(4321).toLocaleString()} / ${(5000).toLocaleString()} left, 679 used, resets ${iso(T + HOUR)}`,
    );
  });

  // The master's report: the card still showed budget while DevHub could
  // no longer read GitHub. The reading was kept from the last success and
  // nothing marked it otherwise when the requests after it failed.
  it("claims no budget once the requests after the reading failed for a rate limit", () => {
    const api: GitHubApiWire = {
      lastAt: T + 60_000,
      lastOkAt: T,
      lastFailure: {
        at: T + 60_000,
        reason:
          "GitHub answered 403: You have exceeded a secondary rate limit.",
        rateLimited: true,
      },
      rates: [core],
    };
    const verdict = rateVerdict(api, core, T + 61_000);
    expect(verdict).toEqual({
      kind: "refused",
      limited: {
        at: T + 60_000,
        reason:
          "GitHub answered 403: You have exceeded a secondary rate limit.",
      },
    });
    expect(rateWords(core, verdict, iso)).toMatch(
      /^none to claim: refused at 2026-12-01T10:01:00.000Z: GitHub answered 403: You have exceeded a secondary rate limit\. \(headers had said /u,
    );
    expect(apiFailing(api)).toBe(true);
    // A success since: the reading is believed again.
    const after = {
      ...api,
      lastOkAt: T + 120_000,
      rates: [{ ...core, readAt: T + 120_000 }],
    };
    expect(rateVerdict(after, after.rates[0]!, T + 121_000)).toEqual({
      kind: "live",
    });
    expect(apiFailing(after)).toBe(false);
  });

  it("is stale once a request failed after it, for any reason", () => {
    const api: GitHubApiWire = {
      lastOkAt: T,
      lastFailure: {
        at: T + 5_000,
        reason: "fetch failed",
        rateLimited: false,
      },
      rates: [core],
    };
    expect(rateVerdict(api, core, T + 6_000)).toEqual({
      kind: "stale",
      why: "failed",
      at: T + 5_000,
    });
    // A refusal that carried headers read them at the same moment: not stale.
    expect(
      rateVerdict(
        { ...api, lastFailure: { at: T, reason: "x", rateLimited: false } },
        core,
        T + 6_000,
      ),
    ).toEqual({ kind: "live" });
  });

  it("is stale once its reset went by, a used-up one included", () => {
    const empty = { ...core, remaining: 0, used: 5000 };
    const api: GitHubApiWire = { lastOkAt: T, rates: [empty] };
    const verdict = rateVerdict(api, empty, T + HOUR);
    expect(verdict).toEqual({ kind: "stale", why: "reset", at: T + HOUR });
    expect(rateWords(empty, verdict, iso)).toMatch(
      /^stale: reset at 2026-12-01T11:00:00.000Z went by, not read since/u,
    );
  });

  it("claims none while REST's client waits out a limit, or retry-after runs", () => {
    const backoff: GitHubApiWire = {
      lastOkAt: T,
      rates: [core],
      backoffUntil: T + 60_000,
      backoffWhy: "GitHub's secondary rate limit: waiting 60 s",
    };
    expect(apiLimited(backoff, T + 1)).toEqual({
      reason: "GitHub's secondary rate limit: waiting 60 s",
      until: T + 60_000,
    });
    expect(rateVerdict(backoff, core, T + 1).kind).toBe("refused");
    expect(apiLimited(backoff, T + 60_000)).toBeUndefined();
    expect(
      apiLimited({ rates: [], retryAfterUntil: T + 30_000 }, T)?.until,
    ).toBe(T + 30_000);
  });
});
