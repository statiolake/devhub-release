import { bothRead } from "./refusal.js";
import { describe, expect, it } from "vitest";
import { profileLeftWords } from "./profileChoices.js";

describe("what a profile's plan has left, in the page's words", () => {
  const now = new Date(2026, 11, 16, 9, 0).getTime();

  it("says each window's share left and its reset to come", () => {
    expect(
      profileLeftWords(
        {
          left: {
            kind: "windows",
            windows: [
              {
                window: "5-hour",
                percent: 41.6,
                resetsAt: new Date(2026, 11, 16, 14, 5).getTime(),
              },
              { window: "7-day", percent: null, resetsAt: null },
            ],
          },
        },
        now,
      ),
    ).toBe("5 時間枠 残り 42%（14:05 にリセット）、週間枠 残り 不明");
  });

  it("says an API key has no limits, and why it cannot start now", () => {
    expect(profileLeftWords({ left: { kind: "none" } }, now)).toBe(
      "使用上限なし",
    );
    expect(
      profileLeftWords(
        {
          limited: {
            reason: bothRead("上限に達した"),
            until: new Date(2026, 11, 16, 10, 30).getTime(),
          },
        },
        now,
      ),
    ).toBe("いまは使えない: 上限に達した（10:30 まで）");
  });

  it("says a limit as over, and its window as whole, once its end has passed", () => {
    const resetsAt = now - 60_000;
    expect(
      profileLeftWords(
        {
          left: {
            kind: "windows",
            windows: [{ window: "5-hour", percent: 0, resetsAt }],
          },
          limited: { reason: bothRead("使用上限に到達"), until: resetsAt },
        },
        now,
      ),
    ).toBe("5 時間枠 残り 100%");
  });

  it("says nothing when nothing was read", () => {
    expect(profileLeftWords({}, now)).toBeUndefined();
  });
});
