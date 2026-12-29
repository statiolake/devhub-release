import { describe, expect, it } from "vitest";
import {
  baseName,
  climbsAboveRoot,
  goesUp,
  isAbsolutePath,
  isNamesOnly,
  joinPath,
  normalisePath,
  parentPath,
  placePath,
  stripSlashes,
  wholePath,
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

describe("what a path is judged by", () => {
  it.each([
    ["/a", true],
    ["/", true],
    ["a", false],
    ["~/a", false],
    ["", false],
    ["/a\0", false],
  ])("%j is from the root: %s", (path, answer) => {
    expect(isAbsolutePath(path)).toBe(answer);
  });

  it.each([
    ["a/../b", true],
    ["..", true],
    ["/a/..", true],
    ["a..b/...", false],
    ["..a", false],
  ])("%s goes up: %s", (path, answer) => {
    expect(goesUp(path)).toBe(answer);
  });

  it.each([
    ["1.2.3", true],
    ["cmd/1.2", true],
    ["", false],
    ["a//b", false],
    ["a/.", false],
    ["../a", false],
    ["/a", false],
  ])("%j is names only: %s", (path, answer) => {
    expect(isNamesOnly(path)).toBe(answer);
  });

  it("leaves a `..` of a path made whole to the file system", () => {
    expect(wholePath("/a/", "../b")).toBe("/a/../b");
    expect(wholePath("/", "b")).toBe("/b");
    expect(wholePath("/a", "/b")).toBe("/b");
  });
});
