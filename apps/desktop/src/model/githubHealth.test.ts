import { aGitHubRate } from "./githubBudget.testKit.js";
import { describe, expect, it } from "vitest";
import { githubHealth } from "./githubHealth.js";
import { projectUrl } from "./projectRef.js";

describe("GitHub polling's health", () => {
  it("is the mode, unless an active one failed or is short of rate limit", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    const apis = (remaining: number) => ({
      rest: { rates: [] },
      graphql: {
        lastOkAt: now,
        rates: [
          {
            resource: "graphql",
            limit: 5000,
            remaining,
            used: 5000 - remaining,
            resetAt: now + 3_600_000,
            readAt: now,
          },
        ],
      },
    });
    expect(githubHealth({ state: "idle" })).toEqual({ health: "idle" });
    expect(githubHealth({ state: "active", apis: apis(4000) }, now)).toEqual({
      health: "active",
    });
    expect(githubHealth({ state: "active", problem: "HTTP 502" })).toEqual({
      health: "backing_off",
      reason: "「最後のエラー」を参照",
    });
    expect(githubHealth({ state: "active", apis: apis(50) }, now)).toEqual({
      health: "backing_off",
      reason: "レート制限の残りがわずか（残り 50）",
    });
    expect(
      githubHealth({ state: "active", apis: apis(1000) }, now).reason,
    ).toBe("レート制限の残りが 20%。間隔を空けて取得");
    // A low reading whose window is over is not believed.
    expect(
      githubHealth({ state: "active", apis: apis(50) }, now + 3_600_000),
    ).toEqual({ health: "active" });
  });

  it("backs off while an API's last requests failed for a rate limit, whatever the headers said", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(
      githubHealth(
        {
          state: "active",
          apis: {
            graphql: { rates: [] },
            rest: {
              lastOkAt: now - 10_000,
              lastFailure: {
                at: now - 1_000,
                reason: {
                  message: "GitHub answered 429: Too Many Requests.",
                  shown: "GitHub の利用上限に達しています。",
                },
                rateLimited: true,
              },
              rates: [
                aGitHubRate({
                  limit: 5000,
                  remaining: 4999,
                  used: 1,
                  resetAt: now + 60_000,
                  readAt: now - 10_000,
                }),
              ],
            },
          },
        },
        now,
      ),
    ).toEqual({
      health: "backing_off",
      reason: "REST のレート制限: GitHub の利用上限に達しています。",
    });
  });

  it("links a board to its page", () => {
    expect(projectUrl("acme/7")).toBe(
      "https://github.com/orgs/acme/projects/7",
    );
    expect(projectUrl("nope")).toBeUndefined();
  });
});
