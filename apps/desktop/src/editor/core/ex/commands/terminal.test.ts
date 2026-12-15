/**
 * `:terminal`: the tree's split below this window, a terminal with the keys.
 */

import { describe, expect, it } from "vitest";
import { FakeTree, oneWindow } from "../../testing/tree";
import { vim } from "../../testing/vim";
import { terminal } from "./terminal";

describe(":terminal", () => {
  it("asks the tree for a terminal below this window, with the keyboard", () => {
    const t = new FakeTree(oneWindow("a"));
    const v = vim("a‖bc", { session: t.store, entries: [terminal] });
    v.keys(":ter<CR>");
    expect(t.sent).toEqual([["split", "down", "--of", "editor:1", "--focus"]]);
    expect(v.engine.message?.error).not.toBe(true);
  });

  it("takes no argument", () => {
    const t = new FakeTree(oneWindow("a"));
    const v = vim("a‖bc", { session: t.store, entries: [terminal] });
    v.keys(":terminal ls<CR>");
    expect(t.sent).toEqual([]);
    expect(v.engine.message?.error).toBe(true);
  });
});
