/** Files dropped from the OS: opened where they were dropped, as `:e` there. */

import { describe, expect, it } from "vitest";
import { bufferForPath, setModified } from "./buffers";
import { openDropped } from "./drop";
import {
  bufferOf,
  currentTabPage,
  currentWindow,
  currentWindowId,
  emptySession,
  windowOf,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { splitWindow } from "./windows";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** Two windows side by side, `a.ts` in the left (1), `b.ts` in the right, which is current. */
function twoWindows(): { session: Session; left: number; right: number } {
  let s = must(openPath(emptySession("/work").session, { path: "a.ts" }));
  const left = currentWindowId(s);
  s = must(splitWindow(s, { side: "right" }));
  s = must(openPath(s, { path: "b.ts" }));
  return { session: s, left, right: currentWindowId(s) };
}

describe("openDropped", () => {
  it("opens the file in the window it was dropped on, which becomes current; the other window is untouched", () => {
    const { session, left, right } = twoWindows();
    const s = must(
      openDropped(session, { kind: "window", window: left }, ["/work/c.ts"]),
    );
    expect(currentWindowId(s)).toBe(left);
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/c.ts");
    expect(bufferOf(s, windowOf(s, right).buffer).path).toBe("/work/b.ts");
  });

  it("keeps the changes of the buffer it replaces in that window (hidden, as :e does), asking nothing", () => {
    const { session, left } = twoWindows();
    const a = windowOf(session, left).buffer;
    const step = openDropped(
      setModified(session, a, true),
      {
        kind: "window",
        window: left,
      },
      ["/elsewhere/notes.md"],
    );
    const s = must(step);
    expect(bufferOf(s, a)).toMatchObject({ modified: true, loaded: true });
    // A file outside the Workspace folder opens as `:e /abs/path` does.
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe(
      "/elsewhere/notes.md",
    );
  });

  it("several files: the first in the window, the rest listed buffers not loaded yet", () => {
    const { session, left } = twoWindows();
    const s = must(
      openDropped(session, { kind: "window", window: left }, [
        "/work/c.ts",
        "/work/d.ts",
        "/work/b.ts",
      ]),
    );
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/c.ts");
    const d = bufferForPath(s, "/work/d.ts");
    expect(d).toBeDefined();
    expect(bufferOf(s, d!)).toMatchObject({ listed: true, loaded: false });
    // One that is open already stays the one buffer it is.
    expect(
      [...s.buffers.values()].filter((one) => one.path === "/work/b.ts"),
    ).toHaveLength(1);
  });

  it("a file the window shows already: that window made current, nothing read again", () => {
    const { session, left } = twoWindows();
    const step = openDropped(session, { kind: "window", window: left }, [
      "/work/a.ts",
    ]);
    expect(step.effects).toEqual([]);
    expect(currentWindowId(step.session)).toBe(left);
  });

  it("on the tab strip: a new tab page with the first file", () => {
    const { session } = twoWindows();
    const s = must(
      openDropped(session, { kind: "tabStrip" }, ["/work/c.ts", "/work/d.ts"]),
    );
    expect(s.tabPages).toHaveLength(2);
    expect(currentTabPage(s)).toBe(s.tabPages[1]);
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/c.ts");
    expect(bufferForPath(s, "/work/d.ts")).toBeDefined();
  });

  it("nothing dropped: nothing changes", () => {
    const { session, left } = twoWindows();
    expect(
      openDropped(session, { kind: "window", window: left }, []).session,
    ).toBe(session);
  });
});
