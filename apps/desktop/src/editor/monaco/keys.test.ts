import { aKeyInput } from "../../model/vimKeys.testKit";
import { describe, expect, it } from "vitest";
import { isCanonicalKey } from "../core/keys";
import { readKey, type KeyInput } from "./keys";

const ev = (key: string, over: Partial<KeyInput> = {}): KeyInput =>
  aKeyInput({ key, code: over.code ?? "", ...over });

const read = (e: KeyInput, optionIsMeta = false) => {
  const r = readKey(e, optionIsMeta);
  if (r.kind === "key") expect(isCanonicalKey(r.key)).toBe(true);
  return r.kind === "key" ? r.key : r.kind;
};

describe("a keydown as a Key", () => {
  it("plain characters are themselves, Shift in the character", () => {
    expect(read(ev("j", { code: "KeyJ" }))).toBe("j");
    expect(read(ev("A", { code: "KeyA", shiftKey: true }))).toBe("A");
    expect(read(ev(" ", { code: "Space" }))).toBe(" ");
    expect(read(ev("<", { code: "Comma", shiftKey: true }))).toBe("<");
    expect(read(ev("|", { shiftKey: true }))).toBe("|");
    expect(read(ev("あ"))).toBe("あ");
    expect(read(ev("!", { shiftKey: true }))).toBe("!");
  });

  it("named keys, with their modifiers in Vim's order", () => {
    expect(read(ev("Escape"))).toBe("<Esc>");
    expect(read(ev("Enter"))).toBe("<CR>");
    expect(read(ev("Backspace"))).toBe("<BS>");
    expect(read(ev("Tab", { shiftKey: true }))).toBe("<S-Tab>");
    expect(read(ev("ArrowDown", { metaKey: true, altKey: true }), true)).toBe(
      "<D-M-Down>",
    );
    expect(read(ev("F1"))).toBe("<F1>");
  });

  it("Option with a key that types nothing is Meta, whatever optionIsMeta says", () => {
    expect(read(ev("ArrowLeft", { altKey: true }))).toBe("<M-Left>");
    expect(read(ev("ArrowRight", { altKey: true }))).toBe("<M-Right>");
    expect(read(ev("ArrowDown", { metaKey: true, altKey: true }))).toBe(
      "<D-M-Down>",
    );
    expect(read(ev("Home", { altKey: true }))).toBe("<M-Home>");
    // Keys that type something stay the layout's.
    expect(read(ev("Backspace", { altKey: true }))).toBe("<BS>");
    expect(read(ev("Enter", { altKey: true }))).toBe("<CR>");
  });

  it("Ctrl: case means nothing, Shift on a letter is said", () => {
    expect(read(ev("w", { ctrlKey: true }))).toBe("<C-w>");
    expect(read(ev("W", { ctrlKey: true, shiftKey: true }))).toBe("<C-S-w>");
    expect(read(ev("[", { ctrlKey: true }))).toBe("<C-[>");
    expect(read(ev("<", { ctrlKey: true, shiftKey: true }))).toBe("<C-lt>");
    expect(read(ev(" ", { ctrlKey: true }))).toBe("<C-Space>");
  });

  it("Cmd: lower case with S-, Cmd+Shift+Z as Chrome reports it", () => {
    expect(read(ev("z", { metaKey: true }))).toBe("<D-z>");
    expect(read(ev("z", { metaKey: true, shiftKey: true }))).toBe("<D-S-z>");
    expect(read(ev("Z", { metaKey: true, shiftKey: true }))).toBe("<D-S-z>");
    expect(read(ev("l", { metaKey: true, shiftKey: true }))).toBe("<D-S-l>");
    expect(read(ev("s", { metaKey: true }))).toBe("<D-s>");
  });

  it("a Command or Control chord is on its key's letter where the layout has no ASCII there", () => {
    expect(read(ev("т", { code: "KeyN", ctrlKey: true }))).toBe("<C-n>");
    expect(read(ev("й", { code: "KeyQ", metaKey: true }))).toBe("<D-q>");
    expect(read(ev("Т", { code: "KeyN", ctrlKey: true, shiftKey: true }))).toBe(
      "<C-S-n>",
    );
    expect(read(ev("т", { code: "KeyN" }))).toBe("т");
  });

  it("Option is Meta only when it is said to be, from the physical key", () => {
    expect(read(ev("∑", { code: "KeyW", altKey: true }), true)).toBe("<M-w>");
    expect(read(ev("∑", { code: "KeyW", altKey: true }), false)).toBe("∑");
    expect(read(ev("Dead", { code: "KeyE", altKey: true }), true)).toBe(
      "<M-e>",
    );
  });

  it("compositions and dead keys go through; lone modifiers are nothing", () => {
    expect(read(ev("Process", { keyCode: 229 }))).toBe("compose");
    expect(read(ev("a", { isComposing: true }))).toBe("compose");
    expect(read(ev("Dead", { code: "KeyE", altKey: true }))).toBe("compose");
    expect(read(ev("x", { keyCode: 229 }))).toBe("compose");
    expect(read(ev("Shift", { code: "ShiftLeft", shiftKey: true }))).toBe(
      "none",
    );
    expect(read(ev("Meta", { code: "MetaLeft", metaKey: true }))).toBe("none");
    expect(read(ev("Unidentified"))).toBe("none");
  });
});
