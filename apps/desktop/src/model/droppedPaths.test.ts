/** What a drop of files types into a page's input (`droppedPaths.ts`). */

import { describe, expect, it } from "vitest";
import { copiesOnDrop, droppedText } from "./droppedPaths.js";

describe("the paths as an input takes them", () => {
  it("a terminal: one shell word each, bare when nothing in it is the shell's, a space after the last", () => {
    expect(droppedText(["/Users/me/a.png"], "shell")).toBe("/Users/me/a.png ");
    expect(
      droppedText(["/Users/me/My Shots/a b.png", "/tmp/it's.txt"], "shell"),
    ).toBe(`'/Users/me/My Shots/a b.png' '/tmp/it'\\''s.txt' `);
    expect(droppedText(["/tmp/$HOME;rm"], "shell")).toBe(`'/tmp/$HOME;rm' `);
  });

  it("a text field: the paths as they are, a space between", () => {
    expect(droppedText(["/a b/c.txt", "/d.txt"], "plain")).toBe(
      "/a b/c.txt /d.txt",
    );
  });
});

describe("the copy modifier of a drag", () => {
  it("is Option on the Mac and Control elsewhere, as their file managers have it", () => {
    expect(copiesOnDrop("mac", { altKey: true, ctrlKey: false })).toBe(true);
    expect(copiesOnDrop("mac", { altKey: false, ctrlKey: true })).toBe(false);
    expect(copiesOnDrop("windows", { altKey: false, ctrlKey: true })).toBe(
      true,
    );
    expect(copiesOnDrop("linux", { altKey: true, ctrlKey: false })).toBe(false);
  });
});
