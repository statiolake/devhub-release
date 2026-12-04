import { describe, expect, it } from "vitest";
import { shareStructure } from "./sharedStructure";

describe("shareStructure", () => {
  it("gives the last tree back whole when nothing moved", () => {
    const before = { a: [{ id: "x", n: 1 }], b: { c: "d" } };
    expect(shareStructure(before, structuredClone(before))).toBe(before);
  });

  it("keeps every unchanged part, and makes new only what moved and its parents", () => {
    const before = {
      rows: [
        { id: "x", n: 1 },
        { id: "y", n: 2 },
      ],
      other: { c: "d" },
    };
    const next = structuredClone(before);
    next.rows[1]!.n = 3;
    const shared = shareStructure(before, next);
    expect(shared).toEqual(next);
    expect(shared).not.toBe(before);
    expect(shared.other).toBe(before.other);
    expect(shared.rows).not.toBe(before.rows);
    expect(shared.rows[0]).toBe(before.rows[0]);
    expect(shared.rows[1]).not.toBe(before.rows[1]);
  });

  it("matches rows by id, so a row that moved keeps its object", () => {
    const before = [
      { id: "x", n: 1 },
      { id: "y", n: 2 },
    ];
    const shared = shareStructure(
      before,
      structuredClone([...before].reverse()),
    );
    expect(shared[0]).toBe(before[1]);
    expect(shared[1]).toBe(before[0]);
    expect(shared).not.toBe(before);
  });

  it("tells a key added, removed or set to undefined from one unchanged", () => {
    const before: Record<string, unknown> = { a: 1 };
    expect(shareStructure(before, { a: 1, b: undefined })).not.toBe(before);
    expect(shareStructure({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 });
  });

  it("takes anything not plain as new unless it is the same one", () => {
    const date = new Date(0);
    expect(shareStructure(new Date(0), date)).toBe(date);
  });
});
