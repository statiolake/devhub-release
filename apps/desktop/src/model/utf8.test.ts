import { describe, expect, it } from "vitest";
import { utf8Of } from "./utf8.js";

describe("bytes as text", () => {
  it("is the text, a byte order mark and all", () => {
    expect(utf8Of(new TextEncoder().encode("\uFEFFあ😀"))).toBe("\uFEFFあ😀");
  });

  it("is none where a character is cut short, three of an emoji's four bytes too", () => {
    expect(utf8Of(Uint8Array.of(0x61, 0xf0, 0x9f, 0x98))).toBeUndefined();
    expect(utf8Of(Uint8Array.of(0xe3, 0x81))).toBeUndefined();
  });
});
