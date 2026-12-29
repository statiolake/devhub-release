/** A count of tokens, a size and a length of time, as the person reads them everywhere. */

import { describe, expect, it } from "vitest";
import { megabytes, timeLength, tokenCount } from "./amounts.js";

describe("a size", () => {
  it.each([
    [0, "0 MB"],
    [12 * 1024 * 1024, "12 MB"],
    [12.3 * 1024 * 1024 - 1, "12.3 MB"],
    [10 * 1024 * 1024 + 1, "10.1 MB"],
    [488_000_000, "465.4 MB"],
  ])("%d bytes is %s", (bytes, words) => {
    expect(megabytes(bytes)).toBe(words);
  });
});

describe("a count of tokens", () => {
  it.each([
    [0, "0"],
    [999, "999"],
    [1_000, "1k"],
    [1_200, "1.2k"],
    [12_345, "12.3k"],
    [200_000, "200k"],
    [999_940, "999.9k"],
    [999_950, "1M"],
    [1_500_000, "1.5M"],
    [999_990_000, "1B"],
    [2_140_000_000, "2.1B"],
  ])("%d is %s", (tokens, words) => {
    expect(tokenCount(tokens)).toBe(words);
  });
});

describe("a length of time", () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  it.each([
    [-5_000, "0 秒", "0 秒"],
    [45_900, "45 秒", "45 秒"],
    [125_000, "2 分", "2 分 05 秒"],
    [HOUR, "1 時間", "1 時間"],
    [HOUR + 5 * MINUTE, "1 時間 5 分", "1 時間 5 分"],
    [24 * HOUR, "1 日", "1 日"],
    [52 * HOUR + 5 * MINUTE, "2 日 4 時間", "2 日 4 時間"],
  ])("%d ms", (ms, words, running) => {
    expect(timeLength(ms)).toBe(words);
    expect(timeLength(ms, { running: true })).toBe(running);
  });
});

it("writes a length of time in an English line for an Agent", () => {
  expect(
    [45_000, 12 * 60_000, 185 * 60_000, 52 * 3_600_000].map((ms) =>
      timeLength(ms, { language: "en" }),
    ),
  ).toEqual(["45s", "12m", "3h 5m", "2d 4h"]);
});
