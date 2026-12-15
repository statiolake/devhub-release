/** The session as `editor-sessions.json` keeps it (devhubVim's "the stored list" ported). */

import { describe, expect, it } from "vitest";
import { addList, deleteBuffers, noteCursors, setModified } from "./buffers";
import { oneWindow } from "../core/testing/tree";
import { bufferName, bufferOf, type Session, type Step } from "./model";
import { openPath } from "./open";
import { parseSession, serializeSession } from "./persist";
import { goToWindow, openWindow } from "./windows";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** A window the tree made (on `buffer`, else `from`'s), with the keyboard. */
function made(
  s: Session,
  args: { buffer?: number; from?: number } = {},
): Session {
  const one = openWindow(s, args);
  return must(goToWindow(must(one.step), one.window, { place: false }));
}

function sample(): Session {
  let s = oneWindow();
  s = must(openPath(s, { path: "a" }));
  s = made(s, { from: 1 });
  s = must(openPath(s, { path: "b" }));
  const at = { lineNumber: 7, column: 2 };
  s = noteCursors(s, 2, { cursors: [{ head: at, anchor: at }], primary: 0 });
  s = made(s, { from: 2 });
  s = must(openPath(s, { path: "c" }));
  s = must(openPath(s, { path: "d" }));
  s = must(openPath(s, { path: "c" })); // window 3 back on c
  s = must(deleteBuffers(s, { buffers: [4] })); // unlisted, kept
  s = setModified(s, 3, true);
  return s;
}

describe("session persistence", () => {
  it("round trip: numbers, the next ones, windows, alternates and cursors survive; every buffer comes back unmodified, the shown ones loaded; which has the keyboard is the tree's", () => {
    const s = sample();
    const step = parseSession(serializeSession(s), "/work");
    const r = step.session;
    expect(r.next).toEqual(s.next);
    expect(r.windows).toEqual(s.windows);
    expect(r.current).toBeUndefined();
    expect(
      [...r.buffers.values()].map((b) => [
        b.number,
        b.path,
        b.listed,
        b.loaded,
        b.modified,
      ]),
    ).toEqual([
      [1, "/work/a", true, true, false],
      [2, "/work/b", true, true, false],
      [3, "/work/c", true, true, false],
      [4, "/work/d", false, false, false],
    ]);
    expect(r.buffers.get(2)?.lastCursor).toEqual({ lineNumber: 7, column: 2 });
    expect(step.effects).toEqual([
      { type: "loadBuffer", buffer: 1 },
      { type: "openWindow", window: 1 },
      { type: "loadBuffer", buffer: 2 },
      { type: "openWindow", window: 2 },
      { type: "loadBuffer", buffer: 3 },
      { type: "openWindow", window: 3 },
    ]);
  });

  it("junk is dropped: no file, nonsense, a bad version give the empty editor", () => {
    for (const raw of [
      undefined,
      "nonsense",
      "[]",
      '{"version": 3}',
      '{"version": 4}',
    ]) {
      const step = parseSession(raw, "/work");
      expect(step.session.buffers.size).toBe(0);
      expect(step.session.windows.size).toBe(0);
      expect(step.session.next).toEqual({ buffer: 1, window: 1 });
      expect(step.effects).toEqual([]);
    }
  });

  it("an older DevHub's session (version 2) keeps its buffers and windows; its tab pages are not read", () => {
    const stored = JSON.parse(serializeSession(sample())) as Record<
      string,
      unknown
    >;
    const old = {
      ...stored,
      version: 2,
      tabs: [{ layout: { kind: "window", window: 1 }, current: 1 }],
      currentTab: 0,
    };
    const r = parseSession(JSON.stringify(old), "/work").session;
    expect([...r.windows.keys()]).toEqual([1, 2, 3]);
    expect(r.buffers.size).toBe(4);
  });

  it("what is unsound goes and the rest stays; numbers never go back", () => {
    const stored = JSON.parse(serializeSession(sample())) as {
      next: { buffer: number };
      buffers: unknown[];
      windows: { id: number; buffer: number }[];
    };
    stored.next.buffer = 2; // lower than a number in the list
    stored.buffers.push({ number: "x" }, { number: 9, kind: "file" }); // no path
    stored.windows[2].buffer = 99; // window 3 shows a buffer that is not there
    const r = parseSession(JSON.stringify(stored), "/work").session;
    expect(r.next.buffer).toBe(5);
    expect(r.buffers.has(9)).toBe(false);
    expect(r.windows.has(3)).toBe(false);
    expect([...r.windows.keys()]).toEqual([1, 2]);
    // The window's number is not given again either.
    expect(r.next.window).toBe(4);
  });
});

describe("a container file's buffer (CW6)", () => {
  it("keeps its side across a round trip, apart from the machine's file of its path; version 1 still reads", () => {
    let s = oneWindow();
    s = must(openPath(s, { path: "/usr/lib/x.rs", on: "toolchain" }));
    s = made(s, { from: 1 });
    s = must(openPath(s, { path: "/usr/lib/x.rs" }));
    const raw = serializeSession(s);
    const r = parseSession(raw, "/work").session;
    expect(
      [...r.buffers.values()].map((b) => [b.number, b.path, b.on]),
    ).toEqual([
      [1, "/usr/lib/x.rs", "toolchain"],
      [2, "/usr/lib/x.rs", undefined],
    ]);
    const stored = JSON.parse(raw) as {
      version: number;
      buffers: { on?: string }[];
    };
    expect(stored.version).toBe(3);
    // A version-1 session (before container files) is read as it was.
    const { on: _on, ...machine } = stored.buffers[0];
    const one = parseSession(
      JSON.stringify({
        ...stored,
        version: 1,
        buffers: [machine, ...stored.buffers.slice(1)],
      }),
      "/work",
    ).session;
    expect(one.buffers.get(1)?.path).toBe("/usr/lib/x.rs");
    expect(one.buffers.get(1)?.on).toBeUndefined();
    // A side that is not one drops the buffer.
    stored.buffers[0].on = "elsewhere";
    expect(
      parseSession(JSON.stringify(stored), "/work").session.buffers.get(1),
    ).toBeUndefined();
  });
});

describe("a list buffer (P2's result list)", () => {
  function withList(): { s: Session; buffer: number } {
    const s = oneWindow();
    const added = addList(must(openPath(s, { path: "a" })), {
      title: "Grep: foo",
      text: "a.ts:1:2: foo\nb.ts:3:1: foo",
      from: 1,
    });
    return {
      s: made(added.session, { buffer: added.buffer, from: 1 }),
      buffer: added.buffer,
    };
  }

  it("is named by its title, read-only, and loaded in its window", () => {
    const { s, buffer } = withList();
    const entry = bufferOf(s, buffer);
    expect(entry.kind).toBe("list");
    expect(entry.readOnly).toBe(true);
    expect(entry.loaded).toBe(true);
    expect(bufferName(s, entry)).toBe("Grep: foo");
  });

  it("survives a round trip: its kind, title, text, window and read-only", () => {
    const { s, buffer } = withList();
    const r = parseSession(serializeSession(s), "/work").session;
    const entry = bufferOf(r, buffer);
    expect(entry).toMatchObject({
      kind: "list",
      readOnly: true,
      loaded: true,
      modified: false,
      list: {
        title: "Grep: foo",
        text: "a.ts:1:2: foo\nb.ts:3:1: foo",
        from: 1,
      },
    });
    expect(bufferName(r, entry)).toBe("Grep: foo");
  });

  it("a stored list without its title or text is dropped, and no window shows it", () => {
    const { s, buffer } = withList();
    const raw = JSON.parse(serializeSession(s)) as {
      buffers: { number: number; list?: unknown }[];
    };
    for (const b of raw.buffers) if (b.number === buffer) b.list = { title: 3 };
    const r = parseSession(JSON.stringify(raw), "/work").session;
    expect(r.buffers.has(buffer)).toBe(false);
    expect([...r.windows.values()].map((w) => w.buffer)).not.toContain(buffer);
  });
});

describe("a stored page buffer", () => {
  it("is dropped, with its windows: a page is a pane of its own now", () => {
    const s = must(openPath(oneWindow(), { path: "a" }));
    const stored = JSON.parse(serializeSession(s)) as {
      buffers: Record<string, unknown>[];
    };
    stored.buffers.push({
      number: 99,
      kind: "page",
      listed: true,
      page: { extension: "me/pager", title: "Pager" },
    });
    const r = parseSession(JSON.stringify(stored), "/work").session;
    expect(r.buffers.has(99)).toBe(false);
    expect(r.buffers.size).toBe(s.buffers.size);
  });
});
