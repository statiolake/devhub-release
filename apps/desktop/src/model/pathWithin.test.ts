import { describe, expect, it } from "vitest";
import {
  isWithin,
  nearestHolding,
  pathBelow,
  pathMoved,
  staysInside,
} from "./pathWithin.js";

describe("isWithin", () => {
  it.each([
    ["the folder itself", "/a/b", "/a/b", true],
    ["a file in it", "/a/b/c", "/a/b", true],
    ["a folder that only starts alike", "/a/bc", "/a/b", false],
    ["the folder above", "/a", "/a/b", false],
    ["anything absolute, in /", "/a", "/", true],
    ["/ in itself", "/", "/", true],
    ["a relative path, in /", "a", "/", false],
    ["another case", "/A/b", "/a", false],
    ["relative paths of one root", "docs/a.md", "docs", true],
    // A boundary is asked with these too.
    ["a folder with a slash at its end", "/a/b/c", "/a/b/", false],
    ["a folder that is //", "/a", "//", false],
    ["no folder at all", "/a", "", false],
    ["nothing, in nothing", "", "", false],
    ["nothing, in /", "", "/", false],
    ["a Windows path, in its folder's text", "C:\\a\\b", "C:\\a", false],
  ])("%s", (_, path, folder, answer) => {
    expect(isWithin(path, folder)).toBe(answer);
  });

  it("settles no `..`: the caller's paths are real ones", () => {
    expect(isWithin("/a/b/../../etc", "/a/b")).toBe(true);
    expect(isWithin("/a/..b", "/a")).toBe(true);
  });
});

describe("pathBelow", () => {
  it("is the rest of the path, and nothing for the folder itself", () => {
    expect(pathBelow("/a/b/c", "/a")).toBe("b/c");
    expect(pathBelow("/a/b", "/")).toBe("a/b");
    expect(pathBelow("/a", "/a")).toBe("");
    expect(pathBelow("/ab", "/a")).toBeUndefined();
  });
});

describe("pathMoved", () => {
  it("is the folder's new path, and below it for what it holds", () => {
    expect(pathMoved("/a/b", "/a/b", "/c")).toBe("/c");
    expect(pathMoved("/a/b/x/y", "/a/b", "/c")).toBe("/c/x/y");
    expect(pathMoved("/a/bc", "/a/b", "/c")).toBeUndefined();
    expect(pathMoved("/a/b/x", "/a/b", "/")).toBe("/x");
  });
});

describe("nearestHolding", () => {
  const nearest = (path: string, ...folders: string[]) =>
    nearestHolding(path, folders, (folder) => folder);

  it("is the deepest folder the path is in, in whatever order they come", () => {
    expect(nearest("/a/b/c", "/a", "/a/b", "/")).toBe("/a/b");
    expect(nearest("/a/bc", "/a/b", "/a")).toBe("/a");
    expect(nearest("/x", "/a", "/a/b")).toBeUndefined();
  });

  it("is the first of two as deep", () => {
    const folders = [
      { id: 1, root: "/a" },
      { id: 2, root: "/a" },
    ];
    expect(nearestHolding("/a/b", folders, (one) => one.root)?.id).toBe(1);
  });
});

describe("staysInside", () => {
  it.each([
    ["js/a.js", true],
    ["./js/a..b.js", true],
    ["", false],
    ["/a.js", false],
    ["//host/a.js", false],
    ["js/../../a.js", false],
    ["js\\..\\a.js", false],
    ["js/a.js\0", false],
  ])("%j: %s", (path, answer) => {
    expect(staysInside(path)).toBe(answer);
  });
});
