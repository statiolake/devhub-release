/** Files dropped from the OS: opened where they were dropped, as `:e` there. */

import { describe, expect, it } from "vitest";
import { bufferForPath, setModified } from "./buffers";
import { openDropped } from "./drop";
import {
  bufferOf,
  currentWindow,
  currentWindowId,
  windowOf,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { goToWindow, openWindow } from "./windows";
import { oneWindow } from "../core/testing/tree";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** Two windows, `a.ts` in window 1, `b.ts` in window 2, which is current. */
function twoWindows(): { session: Session; left: number; right: number } {
  const made = openWindow(oneWindow("a.ts"), {});
  let s = must(made.step);
  s = must(goToWindow(s, made.window, { place: false }));
  s = must(openPath(s, { path: "b.ts" }));
  return { session: s, left: 1, right: made.window };
}

describe("openDropped", () => {
  it("opens the file in the window it was dropped on, which becomes current; the other window is untouched", () => {
    const { session, left, right } = twoWindows();
    const s = must(openDropped(session, left, ["/work/c.ts"]));
    expect(currentWindowId(s)).toBe(left);
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/c.ts");
    expect(bufferOf(s, windowOf(s, right).buffer).path).toBe("/work/b.ts");
  });

  it("keeps the changes of the buffer it replaces in that window (hidden, as :e does), asking nothing", () => {
    const { session, left } = twoWindows();
    const a = windowOf(session, left).buffer;
    const step = openDropped(setModified(session, a, true), left, [
      "/elsewhere/notes.md",
    ]);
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
      openDropped(session, left, ["/work/c.ts", "/work/d.ts", "/work/b.ts"]),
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
    const step = openDropped(session, left, ["/work/a.ts"]);
    // The keyboard to its place.
    expect(step.effects).toEqual([
      { type: "pane", words: ["focus", `editor:${String(left)}`] },
    ]);
    expect(currentWindowId(step.session)).toBe(left);
  });

  it("nothing dropped: nothing changes", () => {
    const { session, left } = twoWindows();
    expect(openDropped(session, left, []).session).toBe(session);
  });
});
