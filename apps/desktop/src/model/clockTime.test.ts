import { describe, expect, it } from "vitest";
import { agoWords, clockTime, dateTime, timeOfDay } from "./clockTime.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** On the reader's own clock. */
const at = new Date(2026, 9, 3, 16, 5).getTime();

describe("a moment as a line of text says it", () => {
  it("is the clock alone near now, and has its date further off", () => {
    expect(clockTime(at, at + 11 * HOUR)).toBe("16:05");
    expect(timeOfDay(at + 7_000, "seconds")).toBe("16:05:07");
    expect(clockTime(at, at + 13 * HOUR)).toBe("10/3 16:05");
  });

  it("always has its date where the words are kept", () => {
    expect(dateTime(at)).toBe("10/3 16:05");
  });
});

describe("how long ago", () => {
  it.each([
    [0, "たった今"],
    [59_000, "たった今"],
    [MINUTE, "1 分前"],
    [59 * MINUTE, "59 分前"],
    [HOUR, "1 時間前"],
    [23 * HOUR, "23 時間前"],
    [DAY, "昨日"],
    [2 * DAY, "2 日前"],
    [7 * DAY, "1 週間前"],
    [29 * DAY, "4 週間前"],
    [45 * DAY, "1 か月前"],
    [800 * DAY, "2 年前"],
    // A clock that went back.
    [-5_000, "たった今"],
  ])("says %d ms as %s", (ms, words) => {
    expect(agoWords(ms)).toBe(words);
  });

  it("says it in an English line too", () => {
    expect(
      [0, 5 * MINUTE, 3 * HOUR, DAY, 2 * DAY].map((ms) => agoWords(ms, "en")),
    ).toEqual(["just now", "5m ago", "3h ago", "yesterday", "2d ago"]);
  });
});
