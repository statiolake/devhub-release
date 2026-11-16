import { describe, expect, it } from "vitest";
import { pastePhases } from "./paste";

describe("a paste as nvim_paste takes it", () => {
  it("is one call when short", () => {
    expect(pastePhases("a\nb")).toEqual([["a\nb", -1]]);
  });

  it("streams a long one in phases 1, 2…, 3 that join to the text", () => {
    const text = "x".repeat(25);
    const phases = pastePhases(text, 10);
    expect(phases.map(([, phase]) => phase)).toEqual([1, 2, 3]);
    expect(phases.map(([chunk]) => chunk).join("")).toBe(text);
  });

  it("never ends a chunk inside a CR LF or a surrogate pair", () => {
    const crlf = pastePhases("abc\r\ndef", 4);
    expect(crlf.map(([chunk]) => chunk)).toEqual(["abc\r\n", "def"]);
    const emoji = pastePhases("abc😀def", 4);
    expect(emoji.map(([chunk]) => chunk)).toEqual(["abc😀", "def"]);
  });
});
