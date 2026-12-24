import { describe, expect, it } from "vitest";
import {
  ID_PREFIX_MIN,
  isIdOrPrefix,
  named,
  onlyNamed,
  shortId,
} from "./idNames.js";

const ALL = [
  { id: "a1b2c3d4-0001", name: "worker" },
  { id: "a1b2c3d4-0002", name: "a1b2" },
  { id: "e5f6a7b8-0003", name: "a1b2c3d4-0001" },
];
const find = (typed: string) =>
  named(
    ALL,
    typed,
    (one) => one.id,
    (one) => one.name === typed,
  ).map(({ id }) => id.slice(-1));

describe("what names one that has an id", () => {
  it("is its whole id, then its name, then the id's first characters", () => {
    expect(find("a1b2c3d4-0001")).toEqual(["1"]);
    expect(find("a1b2")).toEqual(["2"]);
    expect(find("a1b2c")).toEqual(["1", "2"]);
    expect(find("E5F6")).toEqual(["3"]);
    expect(find("work")).toEqual([]);
    expect(find("")).toEqual([]);
  });

  it("is no beginning shorter than the fewest characters", () => {
    expect(find("e5f6".slice(0, ID_PREFIX_MIN - 1))).toEqual([]);
    expect(isIdOrPrefix("e5f")).toBe(false);
    expect(isIdOrPrefix("e5f6")).toBe(true);
    expect(isIdOrPrefix("e5f6/")).toBe(false);
  });

  it("names one held twice, and none of several", () => {
    const twice = [...ALL, { ...ALL[0]!, name: "later" }];
    expect(onlyNamed(twice, "a1b2c3d4-0001", (one) => one.id)).toBe(ALL[0]);
    expect(onlyNamed(twice, "a1b2", (one) => one.id)).toBeUndefined();
  });

  it("is what an id is said short in", () => {
    expect(onlyNamed(ALL, shortId(ALL[2]!.id), (one) => one.id)).toBe(ALL[2]);
  });
});
