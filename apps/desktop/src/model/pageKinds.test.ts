import { describe, expect, it } from "vitest";
import { aBrowserTabId, aPageId, anAgentId } from "./ids.testKit.js";
import {
  holdsPage,
  PAGE_KINDS,
  pageOfRef,
  pageRef,
  pageText,
  pageWritten,
} from "./pageKinds.js";

describe("which page it is", () => {
  it("is one for two panes that hold it, and another by its kind", () => {
    const one = pageRef(aPageId("p1"), "browser", aBrowserTabId(7));
    const second = pageRef(aPageId("p2"), "browser", aBrowserTabId(7));
    expect(pageOfRef(one)).toBe(pageOfRef(second));
    expect(pageOfRef(pageRef(aPageId("p1"), "editor", 7))).not.toBe(
      pageOfRef(one),
    );
    expect(holdsPage(second, "browser", aBrowserTabId(7))).toBe(true);
    expect(holdsPage(second, "browser", aPageId("p2"))).toBe(false);
  });

  it("reads back what it writes, and refuses what names no page of the kind", () => {
    const pages = {
      terminal: aPageId("rterm0001"),
      agent: anAgentId("a1"),
      editor: 3,
      browser: aBrowserTabId(7),
      page: "owner/repo:side",
      group: "group",
      board: "board",
    } as const;
    for (const of of PAGE_KINDS)
      expect(pageWritten(of, pageText(pages[of]))).toEqual({
        of,
        page: pages[of],
      });
    expect(pageWritten("editor", "x")).toBeUndefined();
    expect(pageWritten("browser", "0")).toBeUndefined();
  });
});
