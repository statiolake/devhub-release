import { describe, expect, it } from "vitest";
import { baseName, joinPath, parentPath, stripSlashes } from "./pathNames.js";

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
