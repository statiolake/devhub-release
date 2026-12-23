import { describe, expect, it } from "vitest";
import { GitStates } from "./gitChanges.js";

const states = (top = "/w") =>
  new GitStates({
    kind: "changes",
    top,
    files: [
      { path: "src/new", state: "untracked" },
      { path: "src/a.ts", state: "changed", index: "1" },
      { path: "src/deep/b.ts", state: "conflict" },
      { path: "docs/c.md", state: "added" },
    ],
  });

describe("how git has a file", () => {
  it("is its own, and an untracked folder's for what is in it", () => {
    const s = states();
    expect(s.of("/w/src/a.ts")).toBe("changed");
    expect(s.of("/w/src/new")).toBe("untracked");
    expect(s.of("/w/src/new/x.ts")).toBe("untracked");
    expect(s.of("/w/src/z.ts")).toBeUndefined();
    expect(s.file("/w/src/a.ts")?.index).toBe("1");
  });

  it("is a folder's by what most needs the person in it, and not the root's or a neighbour's", () => {
    const s = states();
    expect(s.of("/w/src")).toBe("conflict");
    expect(s.of("/w/docs")).toBe("added");
    expect(s.of("/w/do")).toBeUndefined();
    expect(s.of("/w")).toBeUndefined();
  });

  it("is nothing where there is no reading", () => {
    expect(new GitStates(undefined).of("/w/a")).toBeUndefined();
    expect(new GitStates({ kind: "none" }).of("/w/a")).toBeUndefined();
  });
});
