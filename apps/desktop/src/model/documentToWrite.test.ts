import { describe, expect, it } from "vitest";
import { documentToWrite } from "./documentToWrite.js";
import type { TomlValue } from "./tomlValue.js";

/**
 * A small file's reader: single values, a table, a list with defaults of its
 * own and one without, and a list whose one entry can be written alone.
 */
interface Meant extends Record<string, TomlValue> {
  size: number;
  box: { open: boolean; wide: boolean };
  things: { id: string; kind: string; command: string }[];
  rows: { n: number }[];
  tags: string | string[];
}

function reads(document: Record<string, TomlValue>): Meant {
  const {
    size,
    box,
    things,
    rows = [],
    tags = [],
  } = document as Partial<Meant>;
  return {
    size: size ?? 2,
    box: { open: box?.open ?? false, wide: box?.wide ?? false },
    things: (things ?? [{ id: "shipped" } as Meant["things"][number]]).map(
      ({ id, kind = "a", command = kind }) => ({ id, kind, command }),
    ),
    rows,
    tags: Array.isArray(tags) && tags.length === 1 ? tags[0] : tags,
  };
}

/** What a save writes over `written` once `change` was made to what it means. */
function saved(
  written: Record<string, TomlValue>,
  change: (settings: Meant) => void,
  /** The lists of it that are `[[blocks]]`. */
  blocks: readonly unknown[] = [],
): Record<string, TomlValue> {
  const wanted = structuredClone(reads(written));
  change(wanted);
  return documentToWrite({
    written,
    blocks: new Set(blocks),
    meant: reads(written),
    wanted,
    reads,
  });
}

const thing = (id: string, kind = "a") => ({ id, kind, command: kind });

describe("what a save writes", () => {
  it("is nothing the person left out, when nothing changed", () => {
    const files: readonly Record<string, TomlValue>[] = [
      {},
      { size: 2 },
      { box: {} },
      { box: { open: false } },
      { things: [{ id: "x" }] },
    ];
    for (const written of files)
      expect(saved(written, () => undefined)).toEqual(written);
  });

  it("is the key that changed, no other of its table", () => {
    expect(saved({}, (it) => (it.size = 3))).toEqual({ size: 3 });
    expect(saved({}, (it) => (it.box.open = true))).toEqual({
      box: { open: true },
    });
  });

  it("keeps a key set back to its default", () => {
    expect(saved({ size: 3 }, (it) => (it.size = 2))).toEqual({ size: 2 });
    expect(
      saved({ box: { open: true } }, (it) => (it.box.open = false)),
    ).toEqual({ box: { open: false } });
  });

  it("is the same rule in an entry of a list", () => {
    const written = { things: [{ id: "x" }] };
    expect(saved(written, (it) => (it.size = 3))).toEqual({
      ...written,
      size: 3,
    });
    expect(saved(written, (it) => it.things.push(thing("y", "b")))).toEqual({
      things: [{ id: "x" }, { id: "y", kind: "b" }],
    });
  });

  it("asks the reader what a key left out reads as: a default can hang on another key", () => {
    const written = { things: [{ id: "x" }] };
    // The program is still the one it was, which the new kind's is not.
    expect(saved(written, (it) => (it.things[0].kind = "b"))).toEqual({
      things: [{ id: "x", kind: "b", command: "a" }],
    });
    expect(saved(written, (it) => (it.things[0] = thing("x", "b")))).toEqual({
      things: [{ id: "x", kind: "b" }],
    });
  });

  it("has a default list's entries once the list is changed, and an empty one where none are wanted", () => {
    expect(saved({}, (it) => it.things.push(thing("y")))).toEqual({
      things: [{ id: "shipped" }, { id: "y" }],
    });
    expect(saved({}, (it) => (it.things = []))).toEqual({ things: [] });
    expect(saved({ things: [{ id: "x" }] }, (it) => (it.things = []))).toEqual({
      things: [],
    });
  });

  it("keeps the key of a list that is empty now, unless its entries were all there was of it", () => {
    const written = { rows: [{ n: 1 }] };
    const none = (settings: Meant): void => {
      settings.rows = [];
    };
    expect(saved(written, none)).toEqual({ rows: [] });
    expect(saved(written, none, [written.rows])).toEqual({});
  });

  it("keeps a list a list when one entry of it is left", () => {
    const one = (settings: Meant): void => {
      settings.tags = "a";
    };
    expect(saved({ tags: ["a", "b"] }, one)).toEqual({ tags: ["a"] });
    expect(saved({ tags: "b" }, one)).toEqual({ tags: "a" });
  });

  it("is every key stated when that does not read: who writes it says why", () => {
    expect(
      documentToWrite({
        written: { size: 3 },
        blocks: new Set(),
        meant: { size: 3, wide: false },
        wanted: { size: 4, wide: false },
        reads: () => undefined,
      }),
    ).toEqual({ size: 4, wide: false });
  });
});
