import { describe, expect, it } from "vitest";
import {
  baseName,
  climbsAboveRoot,
  joinPath,
  normalisePath,
  parentPath,
  placePath,
  stripSlashes,
} from "./pathNames.js";

describe("a path's name and folder", () => {
  it.each([
    ["a/b/c.ts", "c.ts", "a/b"],
    ["a/b/", "b", "a"],
    ["c.ts", "c.ts", ""],
    ["/devhub", "devhub", "/"],
    ["/", "/", "/"],
  ])("%s is %s in %s", (path, name, folder) => {
    expect(baseName(path)).toBe(name);
    expect(parentPath(path)).toBe(folder);
  });

  it.each([
    ["/", "a", "/a"],
    ["/a", "b", "/a/b"],
    ["/a//", "b/c", "/a/b/c"],
    ["a", "b", "a/b"],
  ])("in %s, %s is %s", (folder, name, path) => {
    expect(joinPath(folder, name)).toBe(path);
  });

  it.each([
    ["/", "/"],
    ["//", "/"],
    ["", ""],
    ["/a//", "/a"],
  ])("%s without its last slashes is %s", (path, bare) => {
    expect(stripSlashes(path)).toBe(bare);
  });
});

describe("a path settled", () => {
  // As it is opened, and as it says which folder it is (undefined: none).
  it.each([
    ["/a/b", "/a/b", "/a/b"],
    ["/a//b/", "/a/b", "/a/b"],
    ["/a/./b/../c", "/a/c", "/a/c"],
    ["/", "/", "/"],
    ["/a/..", "/", "/"],
    ["/a/../../b", "/b", undefined],
    ["/..", "/", undefined],
    ["b/../c", "/root/c", undefined],
    ["../c", "/c", undefined],
    ["/a\0b", "/a\0b", undefined],
  ])("%j is opened as %j and names %j", (path, opened, place) => {
    expect(normalisePath("/root", path)).toBe(opened);
    expect(placePath(path)).toBe(place);
  });

  it("climbs only where a `..` passes `/`", () => {
    expect(climbsAboveRoot("/a/../../b")).toBe(true);
    expect(climbsAboveRoot("/a/../b")).toBe(false);
    expect(climbsAboveRoot("../b")).toBe(false);
  });
});
