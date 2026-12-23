import { describe, expect, it } from "vitest";
import { keptEntries, takeOut } from "./keptEntries.js";
import type { TomlPath } from "./tomlPath.js";
import type { TomlValue } from "./tomlValue.js";

/** The list `things` after a write, `leftOut` of its entries not being used. */
function things(
  written: readonly TomlValue[],
  leftOut: readonly number[],
  wanted: readonly TomlValue[],
) {
  const { document, kept } = keptEntries({
    written: { things: written },
    used: { things: written.filter((_, index) => !leftOut.includes(index)) },
    wanted: { things: wanted },
    leftOut: leftOut.map((index): TomlPath => ["things", index]),
  });
  return { things: document["things"], kept };
}

const a = { id: "a" };
const b = { id: "b" };
const c = { id: "c" };
const bad = { id: "bad", n: "x" };
const worse = { n: "y" };

describe("keptEntries", () => {
  it("keeps an entry left out after what it was after, and says where it is now", () => {
    expect(things([a, bad, b], [1], [a, c, b])).toEqual({
      things: [a, bad, c, b],
      kept: [["things", 1]],
    });
    expect(things([a, bad, b], [1], [b, a])).toEqual({
      things: [b, a, bad],
      kept: [["things", 2]],
    });
    expect(things([a, bad, worse, b], [1, 2], [b])).toEqual({
      things: [bad, worse, b],
      kept: [
        ["things", 0],
        ["things", 1],
      ],
    });
  });

  it("keeps a key left out of an entry that changed, wherever that is now", () => {
    expect(
      keptEntries({
        written: { things: [bad, { ...a, old: 1, size: 1 }] },
        used: { things: [{ ...a, size: 1 }] },
        wanted: { things: [b, { ...a, size: 2 }] },
        leftOut: [
          ["things", 0],
          ["things", 1, "old"],
        ],
      }),
    ).toEqual({
      document: { things: [bad, b, { ...a, old: 1, size: 2 }] },
      kept: [
        ["things", 0],
        ["things", 2, "old"],
      ],
      replaced: [],
    });
  });

  it("takes what is asked for over a value left out, and what is in a table that goes with it", () => {
    expect(
      keptEntries({
        written: { size: "big", box: { old: 1, open: true }, other: 1 },
        used: { box: { open: true } },
        wanted: { size: 3 },
        leftOut: [["size"], ["box", "old"], ["other"]],
      }),
    ).toEqual({
      document: { size: 3, other: 1 },
      kept: [["other"]],
      // Not what went with its table: nothing took its place.
      replaced: [["size"]],
    });
  });
});

describe("takeOut", () => {
  it("takes out each, whatever order they are named in", () => {
    const document = {
      things: [a, { id: "b", old: 1 }, c, { id: "d", old: 1 }],
      old: 1,
    };
    takeOut(document, [
      ["things", 0],
      ["old"],
      ["things", 1],
      ["things", 1, "old"],
      ["things", 3, "old"],
    ]);
    expect(document).toEqual({ things: [c, { id: "d" }] });
  });
});
