/**
 * Semantic tokens kept per document: a server's delta applied to what it
 * gave last, and the page sent the difference from what it holds.
 */

import { describe, expect, it } from "vitest";
import { ResponseError } from "vscode-languageserver-protocol/node";
import {
  applyServerEdits,
  diffTokens,
  semanticProviderOf,
  SemanticTokenStore,
  type SemanticProvider,
} from "./semanticTokens.js";

const legend = {
  tokenTypes: ["variable", "weird", "function"],
  tokenModifiers: ["readonly"],
};
const FULL: SemanticProvider = {
  legend,
  full: true,
  delta: false,
  range: false,
};
const DELTA: SemanticProvider = { ...FULL, delta: true };

/** `lines` lines, each `let a = f(b);`: a variable, a function, a variable. */
function tokens(lines: number): number[] {
  const data: number[] = [];
  for (let line = 0; line < lines; line++)
    data.push(line === 0 ? 0 : 1, 4, 1, 0, 0, 0, 4, 1, 2, 0, 0, 2, 1, 0, 1);
  return data;
}

/** A server that answers from `answers`, in order, and records what it was asked. */
function server(answers: unknown[]) {
  const asked: { method: string; params: unknown }[] = [];
  return {
    asked,
    ask: (method: string, params: unknown) => {
      asked.push({ method, params });
      const next = answers.shift();
      return next instanceof Error
        ? Promise.reject(next)
        : Promise.resolve(next);
    },
  };
}

const never = () => false;

describe("semanticProviderOf", () => {
  it("reads full, delta and range from the options", () => {
    expect(
      semanticProviderOf({ legend, full: { delta: true }, range: true }),
    ).toEqual({ legend, full: true, delta: true, range: true });
    expect(semanticProviderOf({ legend, full: true })).toMatchObject({
      delta: false,
      range: false,
    });
    expect(semanticProviderOf({ full: true })).toBeUndefined();
  });
});

describe("diffTokens", () => {
  it("is nothing for the same tokens, else one edit between prefix and suffix", () => {
    expect(diffTokens([1, 2, 3], [1, 2, 3])).toEqual([]);
    expect(diffTokens([1, 2, 3, 4], [1, 9, 9, 3, 4])).toEqual([
      { start: 1, deleteCount: 1, data: [9, 9] },
    ]);
    expect(diffTokens([1, 2], [])).toEqual([
      { start: 0, deleteCount: 2, data: [] },
    ]);
    expect(diffTokens([1, 1, 1], [1, 1, 1, 1])).toEqual([
      { start: 3, deleteCount: 0, data: [1] },
    ]);
  });

  it("applied as Monaco applies it, gives the new tokens", () => {
    const before = tokens(50);
    const after = [...before];
    after.splice(100, 5, 0, 2, 3, 2, 0, 0, 4, 1, 0, 0);
    const [edit] = diffTokens(before, after);
    const applied = [...before];
    applied.splice(edit!.start, edit!.deleteCount, ...edit!.data);
    expect(applied).toEqual(after);
  });
});

describe("applyServerEdits", () => {
  it("applies LSP's edits in order of their start", () => {
    expect(
      applyServerEdits(
        [0, 1, 2, 3, 4, 5],
        [
          { start: 4, deleteCount: 1, data: [9] },
          { start: 0, deleteCount: 2 },
        ],
      ),
    ).toEqual([2, 3, 9, 5]);
  });

  it("refuses edits past the end, or overlapping", () => {
    expect(() =>
      applyServerEdits([0, 1], [{ start: 1, deleteCount: 2 }]),
    ).toThrow(/pass the end/u);
    expect(() =>
      applyServerEdits(
        [0, 1, 2],
        [
          { start: 0, deleteCount: 2 },
          { start: 1, deleteCount: 1 },
        ],
      ),
    ).toThrow(/overlap/u);
  });
});

describe("SemanticTokenStore", () => {
  it("sends the page the whole first, then the difference from the id it holds", async () => {
    const store = new SemanticTokenStore(() => undefined);
    const before = tokens(3_000);
    const after = [...before];
    // A keystroke that made `b` a function on line 1500.
    after[1500 * 15 + 13] = 2;
    const fake = server([{ data: before }, { data: after }]);
    const first = await store.full(
      "file:///a.ts",
      undefined,
      FULL,
      fake.ask,
      never,
    );
    expect("data" in first && first.data.length).toBe(45_000);
    const second = await store.full(
      "file:///a.ts",
      first.resultId,
      FULL,
      fake.ask,
      never,
    );
    expect(second).toEqual({
      resultId: expect.any(String) as string,
      edits: [{ start: 1500 * 15 + 13, deleteCount: 1, data: [12] }],
    });
    // What crossed to the page, as JSON: the whole file's tokens, then one edit.
    const whole = JSON.stringify(first).length;
    const edit = JSON.stringify(second).length;
    expect(whole).toBeGreaterThan(90_000);
    expect(edit).toBeLessThan(100);
  });

  it("sends the whole to a page that names an id it does not hold", async () => {
    const store = new SemanticTokenStore(() => undefined);
    const fake = server([{ data: tokens(2) }, { data: tokens(2) }]);
    await store.full("file:///a.ts", undefined, FULL, fake.ask, never);
    const again = await store.full(
      "file:///a.ts",
      "elsewhere",
      FULL,
      fake.ask,
      never,
    );
    expect("data" in again).toBe(true);
    store.forget("file:///a.ts");
    expect(store.size).toBe(0);
  });

  it("asks a server that offers it for the delta from its last id, and applies it", async () => {
    const store = new SemanticTokenStore(() => undefined);
    const before = tokens(4);
    const fake = server([
      { resultId: "s1", data: before },
      { resultId: "s2", edits: [{ start: 3, deleteCount: 1, data: [2] }] },
    ]);
    const first = await store.full(
      "file:///a.ts",
      undefined,
      DELTA,
      fake.ask,
      never,
    );
    const second = await store.full(
      "file:///a.ts",
      first.resultId,
      DELTA,
      fake.ask,
      never,
    );
    expect(fake.asked.map((one) => one.method)).toEqual([
      "textDocument/semanticTokens/full",
      "textDocument/semanticTokens/full/delta",
    ]);
    expect(fake.asked[1]!.params).toEqual({
      textDocument: { uri: "file:///a.ts" },
      previousResultId: "s1",
    });
    // The first token's type went from variable (8) to function (12).
    expect(second).toMatchObject({
      edits: [{ start: 3, deleteCount: 1, data: [12] }],
    });
  });

  it("asks in full once, and says so, when a server refuses its delta", async () => {
    const said: string[] = [];
    const store = new SemanticTokenStore((line) => said.push(line));
    const fake = server([
      { resultId: "s1", data: tokens(1) },
      new ResponseError(-32603, "unknown resultId"),
      { resultId: "s3", data: tokens(2) },
    ]);
    const first = await store.full(
      "file:///a.ts",
      undefined,
      DELTA,
      fake.ask,
      never,
    );
    const second = await store.full(
      "file:///a.ts",
      first.resultId,
      DELTA,
      fake.ask,
      never,
    );
    expect(fake.asked.map((one) => one.method).at(-1)).toBe(
      "textDocument/semanticTokens/full",
    );
    expect(said).toEqual([
      expect.stringMatching(/delta from s1 was refused .*unknown resultId/u),
    ]);
    expect("edits" in second).toBe(true);
  });

  it("does not ask again when the page has cancelled", async () => {
    const store = new SemanticTokenStore(() => undefined);
    const fake = server([
      { resultId: "s1", data: tokens(1) },
      new ResponseError(-32800, "cancelled"),
    ]);
    await store.full("file:///a.ts", undefined, DELTA, fake.ask, never);
    await expect(
      store.full("file:///a.ts", undefined, DELTA, fake.ask, () => true),
    ).rejects.toThrow("cancelled");
    expect(fake.asked).toHaveLength(2);
  });
});
