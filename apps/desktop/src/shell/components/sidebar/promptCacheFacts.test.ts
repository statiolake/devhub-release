import { describe, expect, it } from "vitest";
import type { PromptCacheWire } from "../../../ipc/appShell";
import { promptCacheFacts, timeLeft, tokenCount } from "./promptCacheFacts";

const cache: PromptCacheWire = {
  ttlSeconds: 3600,
  ttlKnown: true,
  expiresAt: 10_000_000,
  hitRatio: 0.91,
  requests: 14,
  misses: 0,
  recacheTokens: 82_000,
};

describe("promptCacheFacts", () => {
  it("draws nothing without a cache", () => {
    expect(promptCacheFacts(undefined, 0)).toEqual([]);
  });

  it("counts a warm cache down against its TTL", () => {
    const [fact] = promptCacheFacts(cache, 10_000_000 - 38 * 60_000);
    expect(fact?.text).toBe(
      "キャッシュ: 有効 · 残り 38m（TTL 1h） · ヒット 91% · ミス 0",
    );
    expect(fact?.tone).toBe("unknown");
  });

  it("says when DevHub will auto-compact, only when it will", () => {
    const now = 10_000_000 - 38 * 60_000;
    const [armed] = promptCacheFacts(
      { ...cache, autoCompactAt: 10_000_000 - 60_000 },
      now,
    );
    expect(armed?.text).toBe(
      "キャッシュ: 有効 · 残り 38m（TTL 1h） · 37m 後に Auto-compact · ヒット 91% · ミス 0",
    );
    const [off] = promptCacheFacts(cache, now);
    expect(off?.text).not.toContain("auto-compact");
  });

  it("turns the waiting colour in the last fifth of its life", () => {
    const [fact] = promptCacheFacts(cache, 10_000_000 - 5 * 60_000);
    expect(fact?.tone).toBe("waiting");
  });

  it("says when the TTL was assumed", () => {
    const [fact] = promptCacheFacts(
      { ...cache, ttlSeconds: 300, ttlKnown: false },
      10_000_000 - 45_000,
    );
    expect(fact?.text).toContain(
      "キャッシュ: 有効 · 残り 45s（TTL 5m（推定）） · ヒット 91% · ミス 0",
    );
  });

  it("says what a cold cache costs the next message", () => {
    const [fact] = promptCacheFacts({ ...cache, misses: 2 }, 10_000_001);
    expect(fact?.text).toBe(
      "キャッシュ: 失効 · 次のメッセージで 82k トークンを再キャッシュ · ヒット 91% · ミス 2",
    );
    expect(
      promptCacheFacts({ ...cache, expiresAt: undefined }, 0)[0]?.text,
    ).toMatch(/^キャッシュ: 失効/);
  });
});

describe("formatting", () => {
  it("rounds time up and tokens to the nearest unit", () => {
    expect(timeLeft(58_001)).toBe("59s");
    expect(timeLeft(60_001)).toBe("2m");
    expect(timeLeft(3_600_000)).toBe("1h 0m");
    expect(tokenCount(950)).toBe("950");
    expect(tokenCount(1_250_000)).toBe("1.3M");
  });
});
