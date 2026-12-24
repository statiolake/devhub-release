import { describe, expect, it } from "vitest";
import type { WorkspaceId } from "./ids.js";
import type { PageId } from "./pageId.js";
import {
  holdsPage,
  PAGE_KINDS,
  pageKey,
  pageOfKey,
  pageOfKind,
  pageOfRef,
  pagesTouched,
} from "./pageKinds.js";

const id = (text: string) => text as PageId;

describe("which page it is", () => {
  it("is one for two panes that hold it, and another by its kind", () => {
    const own = { id: id("7"), of: "browser" } as const;
    const second = { id: id("p2"), of: "browser", page: "7" } as const;
    expect(pageOfRef(own)).toBe(pageOfRef(second));
    expect(pageOfRef({ ...own, of: "terminal" })).not.toBe(pageOfRef(own));
    expect(holdsPage(second, "browser", "7")).toBe(true);
    expect(holdsPage(second, "browser", "p2")).toBe(false);
  });

  it("tells the pages of a kind, and of no other", () => {
    const touches = Object.fromEntries(
      PAGE_KINDS.map((of) => [pageOfKind(of, "1"), "agent-1"]),
    );
    for (const of of PAGE_KINDS)
      expect(pagesTouched(touches, of)).toEqual([
        [pageOfKind(of, "1"), "agent-1"],
      ]);
  });

  it("reads back from the key over every Workspace, a `:` in the page too", () => {
    const workspaceId = "ws" as WorkspaceId;
    for (const of of PAGE_KINDS)
      expect(pageOfKey(pageKey(workspaceId, of, "o/r:side"))).toEqual({
        workspaceId,
        of,
        page: "o/r:side",
      });
    expect(pageOfKey("status:x")).toBeUndefined();
  });
});
