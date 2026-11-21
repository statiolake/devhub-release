import { describe, expect, it } from "vitest";
import { pickTierProfile } from "./orchestratorSettings.js";
import { offeredProfiles, unusableFrom } from "./tierUsability.js";
import { extraUsageRemaining, extraUsageRemains } from "./conversation.js";

const base = { provider: "claude", threshold: 90, now: 1_000 };

describe("whether a tier's profile is usable now", () => {
  it("skips a provider near its limit until the window resets", () => {
    const near = {
      ...base,
      windows: [{ window: "5h", usedPercent: 93, resetsAt: 5_000 }],
    };
    expect(unusableFrom(near)).toEqual({
      provider: "claude",
      why: "5h 93%",
      until: 5_000,
    });
    expect(unusableFrom({ ...near, now: 6_000 })).toBeUndefined();
    expect(
      unusableFrom({
        ...base,
        windows: [{ window: "5h", usedPercent: 50, resetsAt: 5_000 }],
      }),
    ).toBeUndefined();
    // No utilization given: only a hard limit counts.
    expect(
      unusableFrom({ ...base, windows: [{ window: "5h" }] }),
    ).toBeUndefined();
  });

  it("skips a provider that recently hit a limit, until its resume", () => {
    expect(unusableFrom({ ...base, limitStops: [3_000] })).toEqual({
      provider: "claude",
      why: "a usage limit was hit",
      until: 3_000,
    });
    expect(unusableFrom({ ...base, limitStops: [500] })).toBeUndefined();
  });

  it("counts Claude usable via API while its fallback is on, thresholds kept otherwise", () => {
    const exhausted = {
      ...base,
      windows: [{ window: "5h", usedPercent: 100, resetsAt: 5_000 }],
      limitStops: [3_000],
    };
    expect(unusableFrom(exhausted)?.why).toBe("5h 100%");
    expect(unusableFrom({ ...exhausted, viaApi: true })).toBeUndefined();
    // Not a way round a CLI that is not there.
    expect(
      unusableFrom({ ...exhausted, viaApi: true, cliNotFound: true })?.why,
    ).toMatch(/not installed/u);
  });

  it("skips one not installed, or whose profile cannot start here", () => {
    expect(unusableFrom({ ...base, cliNotFound: true })?.why).toMatch(
      /not installed/u,
    );
    expect(
      unusableFrom({ ...base, problem: "not usable: no codex" })?.why,
    ).toBe("not usable: no codex");
  });

  it("picks the first usable profile, and gives every reset when all are exhausted", () => {
    const facts: Record<string, Parameters<typeof unusableFrom>[0]> = {
      luna: {
        ...base,
        provider: "codex",
        windows: [{ window: "primary", usedPercent: 99, resetsAt: 4_000 }],
      },
      haiku: { ...base, limitStops: [2_000] },
      sonnet: { ...base, limitStops: [2_000] },
    };
    const pick = pickTierProfile(
      { ultralight: ["luna", "haiku"], standard: ["sonnet"] },
      "ultralight",
      (id) => unusableFrom(facts[id]!),
    );
    expect(pick).toMatchObject({ kind: "exhausted", until: 2_000 });
    expect(
      pick.kind === "exhausted"
        ? pick.skipped.map((one) => one.unusable.until)
        : [],
    ).toEqual([4_000, 2_000, 2_000]);
    facts["haiku"] = base;
    expect(
      pickTierProfile({ ultralight: ["luna", "haiku"] }, "ultralight", (id) =>
        unusableFrom(facts[id]!),
      ),
    ).toEqual({ kind: "profile", profile: "haiku", tier: "ultralight" });
  });

  it("leaves hidden profiles out of the pickers", () => {
    expect(
      offeredProfiles([
        { id: "a" },
        { id: "b", hidden: true },
        { id: "c", hidden: false },
      ]).map((one) => one.id),
    ).toEqual(["a", "c"]);
  });
});

describe("Claude's extra usage", () => {
  const full = {
    ...base,
    windows: [{ window: "5-hour", usedPercent: 100, resetsAt: 5_000 }],
  };
  const extra = (enabled: boolean, used: number, monthlyLimit?: number) => ({
    enabled,
    used,
    ...(monthlyLimit === undefined ? {} : { monthlyLimit }),
  });

  it("keeps Claude usable past a full window while extra usage remains", () => {
    expect(
      unusableFrom({
        ...full,
        extraUsageRemains: extraUsageRemains(extra(true, 2_000, 10_000)),
      }),
    ).toBeUndefined();
    // No limit set: enabled is all it takes.
    expect(
      unusableFrom({
        ...full,
        extraUsageRemains: extraUsageRemains(extra(true, 99_000)),
      }),
    ).toBeUndefined();
  });

  it("does not once it is used up or off", () => {
    for (const used of [extra(true, 10_000, 10_000), extra(false, 0, 10_000)])
      expect(
        unusableFrom({ ...full, extraUsageRemains: extraUsageRemains(used) }),
      ).toEqual({ provider: "claude", why: "5-hour 100%", until: 5_000 });
    expect(extraUsageRemains(undefined)).toBe(false);
    expect(extraUsageRemaining(extra(true, 12_000, 10_000))).toBe(0);
    expect(extraUsageRemaining(extra(true, 2_500, 10_000))).toBe(7_500);
  });

  it("still counts a limit stop: extra usage did not cover that turn", () => {
    expect(
      unusableFrom({ ...base, limitStops: [9_000], extraUsageRemains: true }),
    ).toEqual({
      provider: "claude",
      why: "a usage limit was hit",
      until: 9_000,
    });
  });
});
