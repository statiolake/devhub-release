import { bothRead } from "./refusal.js";
import { describe, expect, it } from "vitest";
import { pickPurposeProfile } from "./orchestratorPurposes.js";
import {
  offeredProfiles,
  purposeUsability,
  unusableFrom,
  type PassUsability,
  type UsabilityFacts,
} from "./purposeUsability.js";
import { extraUsageRemaining, extraUsageRemains } from "./usage.js";

const base: Pick<UsabilityFacts, "provider" | "threshold" | "now"> = {
  provider: "claude",
  threshold: 90,
  now: 1_000,
};

/** What a pass is told of a profile with no paid route. */
const inEveryPass = (
  facts: Parameters<typeof unusableFrom>[0],
): PassUsability | undefined => {
  const unusable = unusableFrom(facts);
  return unusable && { kind: "unusable", unusable };
};

describe("whether a purpose's profile is usable now", () => {
  it("skips a provider near its limit until the window resets", () => {
    const near = {
      ...base,
      windows: [
        {
          window: "5-hour",
          durationMinutes: 300,
          usedPercent: 93,
          resetsAt: 5_000,
        },
      ],
    };
    expect(unusableFrom(near)).toEqual({
      provider: "claude",
      reason: { message: "5-hour 93%", shown: "5 時間枠 93%" },
      until: 5_000,
    });
    expect(unusableFrom({ ...near, now: 6_000 })).toBeUndefined();
    expect(
      unusableFrom({
        ...base,
        windows: [
          {
            window: "5-hour",
            durationMinutes: 300,
            usedPercent: 50,
            resetsAt: 5_000,
          },
        ],
      }),
    ).toBeUndefined();
    // No utilization given: only a hard limit counts.
    expect(
      unusableFrom({
        ...base,
        windows: [{ window: "5-hour", durationMinutes: 300 }],
      }),
    ).toBeUndefined();
  });

  it("skips a provider that recently hit a limit, until its resume", () => {
    expect(unusableFrom({ ...base, limitStops: [3_000] })).toEqual({
      provider: "claude",
      reason: { message: "a usage limit was hit", shown: "使用上限に到達" },
      until: 3_000,
    });
    expect(unusableFrom({ ...base, limitStops: [500] })).toBeUndefined();
  });

  it("counts Claude usable via API while its fallback is on, thresholds kept otherwise", () => {
    const exhausted = {
      ...base,
      windows: [
        {
          window: "5-hour",
          durationMinutes: 300,
          usedPercent: 100,
          resetsAt: 5_000,
        },
      ],
      limitStops: [3_000],
    };
    expect(unusableFrom(exhausted)?.reason.message).toBe("5-hour 100%");
    expect(unusableFrom({ ...exhausted, viaApi: true })).toBeUndefined();
    expect(
      unusableFrom({ ...exhausted, viaApi: true, cliNotFound: true })?.reason
        .message,
    ).toMatch(/not installed/u);
  });

  it("skips a provider an open agent of which stands stopped for want of a sign-in, while it does, past the API key only", () => {
    expect(unusableFrom({ ...base, signedOut: "worker" })).toEqual({
      provider: "claude",
      reason: {
        message: "not signed in (worker stands stopped for it)",
        shown: "サインインしていない（「worker」がそのために停止中）",
      },
    });
    expect(
      unusableFrom({ ...base, signedOut: "worker", viaApi: true }),
    ).toBeUndefined();
    const pick = pickPurposeProfile(
      { gate_checker: ["sonnet", "luna"] },
      "gate_checker",
      (id) =>
        id === "sonnet"
          ? inEveryPass({ ...base, signedOut: "worker" })
          : inEveryPass({ ...base, provider: "codex" }),
    );
    expect(pick).toMatchObject({ kind: "profile", profile: "luna" });
  });

  it("skips one not installed, or whose profile cannot start here", () => {
    expect(
      unusableFrom({ ...base, cliNotFound: true })?.reason.message,
    ).toMatch(/not installed/u);
    expect(
      unusableFrom({ ...base, problem: bothRead("not usable: no codex") })
        ?.reason.message,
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
    const pick = pickPurposeProfile(
      { screener: ["luna", "haiku"], quick_text: ["sonnet"] },
      "screener",
      (id) => inEveryPass(facts[id]!),
    );
    expect(pick).toMatchObject({ kind: "exhausted", until: 2_000 });
    expect(
      pick.kind === "exhausted"
        ? pick.skipped.map((one) => one.unusable.until)
        : [],
    ).toEqual([4_000, 2_000, 2_000]);
    facts["haiku"] = base;
    expect(
      pickPurposeProfile(
        { quick_text: ["luna", "haiku"] },
        "quick_text",
        (id) => inEveryPass(facts[id]!),
      ),
    ).toEqual({ kind: "profile", profile: "haiku", purpose: "quick_text" });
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
    windows: [
      {
        window: "5-hour",
        durationMinutes: 300,
        usedPercent: 100,
        resetsAt: 5_000,
      },
    ],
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
      ).toEqual({
        provider: "claude",
        reason: { message: "5-hour 100%", shown: "5 時間枠 100%" },
        until: 5_000,
      });
    expect(extraUsageRemains(undefined)).toBe(false);
    expect(extraUsageRemaining(extra(true, 12_000, 10_000))).toBe(0);
    expect(extraUsageRemaining(extra(true, 2_500, 10_000))).toBe(7_500);
  });

  it("still counts a limit stop: extra usage did not cover that turn", () => {
    expect(
      unusableFrom({ ...base, limitStops: [9_000], extraUsageRemains: true }),
    ).toEqual({
      provider: "claude",
      reason: { message: "a usage limit was hit", shown: "使用上限に到達" },
      until: 9_000,
    });
  });
});

describe("subscriptions before pay-per-use", () => {
  const claudeOut: UsabilityFacts = {
    ...base,
    windows: [
      {
        window: "5-hour",
        durationMinutes: 300,
        usedPercent: 100,
        resetsAt: 9_000,
      },
    ],
  };
  const codexOut: UsabilityFacts = {
    ...base,
    provider: "codex",
    windows: [{ window: "primary", usedPercent: 100, resetsAt: 8_000 }],
  };
  const codexFine: UsabilityFacts = { ...base, provider: "codex" };
  const pick = (
    purposes: Parameters<typeof pickPurposeProfile>[0],
    facts: Record<string, UsabilityFacts>,
    purpose: Parameters<typeof pickPurposeProfile>[1] = "gate_checker",
  ) =>
    pickPurposeProfile(purposes, purpose, (id, pass) =>
      purposeUsability(facts[id]!, pass),
    );
  const list = { gate_checker: ["claude", "codex"] };

  it("takes Codex's subscription before Claude's API key or extra usage", () => {
    expect(
      pick(list, {
        claude: { ...claudeOut, viaApi: true, extraUsageRemains: true },
        codex: codexFine,
      }),
    ).toEqual({ kind: "profile", profile: "codex", purpose: "gate_checker" });
  });

  it("takes Codex when Claude has a key but the API is not allowed (limit reached, no credit)", () => {
    expect(
      pick(list, {
        claude: { ...claudeOut, viaApi: false },
        codex: codexFine,
      }),
    ).toEqual({ kind: "profile", profile: "codex", purpose: "gate_checker" });
  });

  it("goes to Claude via the API key when every plan is out", () => {
    expect(
      pick(list, {
        claude: { ...claudeOut, viaApi: true, extraUsageRemains: true },
        codex: codexOut,
      }),
    ).toEqual({
      kind: "profile",
      profile: "claude",
      purpose: "gate_checker",
      route: "api",
    });
  });

  it("goes to extra usage without the API, or before it when so set", () => {
    const facts = { codex: codexOut };
    expect(
      pick(list, {
        ...facts,
        claude: { ...claudeOut, viaApi: false, extraUsageRemains: true },
      }),
    ).toMatchObject({ profile: "claude", route: "extra-usage" });
    expect(
      pick(list, {
        ...facts,
        claude: {
          ...claudeOut,
          viaApi: true,
          extraUsageRemains: true,
          apiBeforeExtraUsage: false,
        },
      }),
    ).toMatchObject({ profile: "claude", route: "extra-usage" });
    expect(pick(list, { ...facts, claude: claudeOut })).toMatchObject({
      kind: "exhausted",
    });
  });

  it("tries every fallback purpose's plans before any paid route", () => {
    expect(
      pick(
        { screener: ["claude"], quick_text: ["codex"] },
        { claude: { ...claudeOut, viaApi: true }, codex: codexFine },
        "screener",
      ),
    ).toEqual({ kind: "profile", profile: "codex", purpose: "quick_text" });
    expect(
      pick(
        { screener: ["claude"], quick_text: ["codex"] },
        { claude: { ...claudeOut, viaApi: true }, codex: codexOut },
        "screener",
      ),
    ).toMatchObject({ profile: "claude", purpose: "screener", route: "api" });
  });

  it("keeps a single profile's order: plan, then API, then extra usage", () => {
    const one = { gate_checker: ["claude"] };
    expect(pick(one, { claude: base })).toEqual({
      kind: "profile",
      profile: "claude",
      purpose: "gate_checker",
    });
    expect(
      pick(one, {
        claude: { ...claudeOut, viaApi: true, extraUsageRemains: true },
      }),
    ).toMatchObject({ route: "api" });
    expect(
      pick(one, { claude: { ...claudeOut, extraUsageRemains: true } }),
    ).toMatchObject({ route: "extra-usage" });
    expect(
      pick(one, {
        claude: { ...claudeOut, extraUsageRemains: true, limitStops: [9_000] },
      }),
    ).toMatchObject({ kind: "exhausted" });
  });
});
