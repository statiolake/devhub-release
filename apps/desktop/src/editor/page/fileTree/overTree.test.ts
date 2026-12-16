// @vitest-environment jsdom

/**
 * A drop on the file tree is the tree's, never the page's open in its
 * window (statiolake/project-items#324): `overTree` is what the page's drop
 * listener (`drops.ts`) and the Editor's input (`mount.tsx`) ask.
 */

import { describe, expect, it } from "vitest";
import { overTree, TREE_ELEMENT_CLASS } from "./tree";

describe("over the tree", () => {
  it("is any element inside the tree's element, and nothing outside it", () => {
    const host = document.createElement("div");
    const tree = document.createElement("div");
    tree.className = TREE_ELEMENT_CLASS;
    const row = document.createElement("div");
    const label = document.createElement("span");
    row.append(label);
    tree.append(row);
    const editor = document.createElement("div");
    host.append(tree, editor);
    document.body.append(host);
    expect(overTree(label)).toBe(true);
    expect(overTree(tree)).toBe(true);
    expect(overTree(editor)).toBe(false);
    expect(overTree(null)).toBe(false);
    host.remove();
  });
});
