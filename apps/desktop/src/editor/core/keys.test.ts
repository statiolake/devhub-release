import { describe, expect, it } from "vitest";
import {
  canonicalKey,
  isCanonicalKey,
  keyChar,
  keyParts,
  parseKeys,
  printKeys,
} from "./keys";

describe("Vim key notation", () => {
  it("splits notation into keys", () => {
    expect(parseKeys("d2w<Esc>")).toEqual(["d", "2", "w", "<Esc>"]);
    expect(parseKeys('"a3dd')).toEqual(['"', "a", "3", "d", "d"]);
    expect(parseKeys("<C-w>j<lt>x")).toEqual(["<C-w>", "j", "<", "x"]);
    expect(parseKeys("fあ👍🏽")).toEqual(["f", "あ", "👍🏽"]);
    expect(parseKeys("")).toEqual([]);
  });

  it("reads a < that starts no key as the character", () => {
    expect(parseKeys("a<b")).toEqual(["a", "<", "b"]);
    expect(parseKeys("<")).toEqual(["<"]);
    expect(parseKeys("<>")).toEqual(["<", ">"]);
    expect(parseKeys("x <= 3")).toEqual(["x", " ", "<", "=", " ", "3"]);
  });

  it("throws on what looks like a named key and is none", () => {
    expect(() => parseKeys("<Ecs>")).toThrow(/<Ecs> というキーはありません/u);
    expect(() => parseKeys("<C-Foo>")).toThrow(
      /<C-Foo> というキーはありません/u,
    );
  });

  it("spells every key one way", () => {
    const cases: [string, string][] = [
      ["<esc>", "<Esc>"],
      ["<Escape>", "<Esc>"],
      ["<Return>", "<CR>"],
      ["<Enter>", "<CR>"],
      ["<BackSpace>", "<BS>"],
      ["<Delete>", "<Del>"],
      ["<Space>", " "],
      ["<lt>", "<"],
      ["<Bar>", "|"],
      ["<Bslash>", "\\"],
      ["<c-w>", "<C-w>"],
      ["<C-W>", "<C-w>"],
      ["<C-A>", "<C-a>"],
      ["<C-S-a>", "<C-S-a>"],
      ["<S-C-a>", "<C-S-a>"],
      ["<D-Z>", "<D-S-z>"],
      ["<S-D-z>", "<D-S-z>"],
      ["<D-A-Down>", "<D-M-Down>"],
      ["<A-x>", "<M-x>"],
      ["<M-X>", "<M-S-x>"],
      ["<S-a>", "A"],
      ["<S-!>", "!"],
      ["<S-Tab>", "<S-Tab>"],
      ["<C-Space>", "<C-Space>"],
      ["<C-lt>", "<C-lt>"],
      ["<C-<>", "<C-lt>"],
      ["<M->>", "<M->>"],
      ["<D-s>", "<D-s>"],
      ["<C-[>", "<C-[>"],
      ["<F12>", "<F12>"],
    ];
    for (const [written, canonical] of cases) {
      expect(canonicalKey(written), written).toBe(canonical);
      expect(isCanonicalKey(canonical), canonical).toBe(true);
    }
    expect(isCanonicalKey("<C-W>")).toBe(false);
    expect(isCanonicalKey("<Space>")).toBe(false);
    expect(isCanonicalKey("ab")).toBe(false);
    expect(() => canonicalKey("ab")).toThrow(/not one key/u);
  });

  it("takes a key apart", () => {
    expect(keyParts("<D-S-z>")).toEqual({
      modifiers: new Set(["D", "S"]),
      char: "z",
    });
    expect(keyParts("<C-lt>")).toEqual({
      modifiers: new Set(["C"]),
      char: "<",
    });
    expect(keyParts("<S-Tab>")).toEqual({
      modifiers: new Set(["S"]),
      name: "Tab",
    });
    expect(keyParts("<")).toEqual({ modifiers: new Set(), char: "<" });
  });

  it("gives the character of a character argument", () => {
    expect(keyChar("x")).toBe("x");
    expect(keyChar("あ")).toBe("あ");
    expect(keyChar("<")).toBe("<");
    expect(keyChar("<Tab>")).toBe("\t");
    expect(keyChar("<CR>")).toBe("\r");
    expect(keyChar("<C-w>")).toBeUndefined();
    expect(keyChar("<Esc>")).toBeUndefined();
  });

  it("prints keys back as notation", () => {
    const keys = ["d", "<", "<C-w>", " ", "<Esc>"];
    expect(printKeys(keys)).toBe("d<lt><C-w><Space><Esc>");
    expect(parseKeys(printKeys(keys))).toEqual(keys);
  });
});
