/** The session as `editor-sessions.json` keeps it (devhubVim's "the stored list" ported). */

import { describe, expect, it } from "vitest";
import { addList, deleteBuffers, noteCursors, setModified } from "./buffers";
import {
  bufferName,
  bufferOf,
  currentWindow,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPage, openPath } from "./open";
import { windowsOf } from "./layout";
import { parseSession, serializeSession } from "./persist";
import { goToWindow, splitWindow } from "./windows";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function sample(): Session {
  let s = emptySession("/work").session;
  s = must(openPath(s, { path: "a" }));
  s = must(openPath(s, { path: "b", split: "right" }));
  const at = { lineNumber: 7, column: 2 };
  s = noteCursors(s, 2, { cursors: [{ head: at, anchor: at }], primary: 0 });
  s = must(openPath(s, { path: "c", tab: true }));
  s = must(openPath(s, { path: "d" }));
  s = must(openPath(s, { path: "c" })); // window 3 back on c
  s = must(deleteBuffers(s, { buffers: [4] })); // unlisted, kept
  s = setModified(s, 3, true);
  return s;
}

describe("session persistence", () => {
  it("round trip: numbers, the next ones, layouts, alternates and cursors survive; every buffer comes back unmodified, the shown ones loaded", () => {
    const s = sample();
    const step = parseSession(serializeSession(s), "/work");
    const r = step.session;
    expect(r.next).toEqual(s.next);
    expect(r.tabPages).toEqual(s.tabPages);
    expect(r.currentTab).toBe(1);
    expect(r.windows).toEqual(s.windows);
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
    for (const raw of [undefined, "nonsense", "[]", '{"version": 3}']) {
      const step = parseSession(raw, "/work");
      expect(step.session.tabPages).toHaveLength(1);
      expect(step.session.next).toEqual({ buffer: 2, window: 2, tab: 2 });
      expect(step.effects).toEqual([
        { type: "loadBuffer", buffer: 1 },
        { type: "openWindow", window: 1 },
      ]);
    }
  });

  it("what is unsound goes and the rest stays; numbers never go back", () => {
    const stored = JSON.parse(serializeSession(sample())) as {
      next: { buffer: number };
      buffers: unknown[];
      windows: { id: number; buffer: number }[];
      tabs: { layout: unknown }[];
    };
    stored.next.buffer = 2; // lower than a number in the list
    stored.buffers.push({ number: "x" }, { number: 9, kind: "file" }); // no path
    stored.windows[2].buffer = 99; // window 3 shows a buffer that is not there
    const r = parseSession(JSON.stringify(stored), "/work").session;
    expect(r.next.buffer).toBe(5);
    expect(r.buffers.has(9)).toBe(false);
    // the second tab page lost its window, so it goes; the first is left
    expect(r.tabPages).toHaveLength(1);
    expect(r.currentTab).toBe(0);
    expect(r.windows.has(3)).toBe(false);
    // a layout naming one window twice goes too: then nothing is left
    stored.tabs[0].layout = {
      kind: "row",
      children: [
        { node: { kind: "window", window: 1 }, size: 1 },
        { node: { kind: "window", window: 1 }, size: 1 },
      ],
    };
    const empty = parseSession(JSON.stringify(stored), "/work").session;
    expect(empty.tabPages).toHaveLength(1);
    expect([...empty.buffers.values()].map((b) => b.kind)).toEqual([
      "untitled",
    ]);
    expect(empty.buffers.has(5)).toBe(true); // the next number, not 1 again
  });
});

describe("a container file's buffer (CW6)", () => {
  it("keeps its side across a round trip, apart from the machine's file of its path; version 1 still reads", () => {
    let s = emptySession("/work").session;
    s = must(openPath(s, { path: "/usr/lib/x.rs", on: "toolchain" }));
    s = must(openPath(s, { path: "/usr/lib/x.rs", split: "right" }));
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
    expect(stored.version).toBe(2);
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
    const s = emptySession("/work").session;
    const added = addList(must(openPath(s, { path: "a" })), {
      title: "Grep: foo",
      text: "a.ts:1:2: foo\nb.ts:3:1: foo",
      from: 1,
    });
    return {
      s: must(
        splitWindow(added.session, { side: "below", buffer: added.buffer }),
      ),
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

describe("an extension's page buffer (XT6)", () => {
  it("is opened right of the current window once, the keys staying there, and kept across a restart with its extension and title", () => {
    let s = must(openPath(emptySession("/work").session, { path: "a" }));
    s = must(splitWindow(s, { side: "right" }));
    // From the left window of two: beside it, between the two.
    s = must(goToWindow(s, 1));
    const from = currentWindow(s).id;
    const step = openPage(s, { extension: "me/pager", title: "Pager" });
    s = must(step);
    expect(currentWindow(s).id).toBe(from);
    const tab = s.tabPages[s.currentTab]!;
    const windows = windowsOf(tab.layout);
    expect(windows).toHaveLength(3);
    expect(windows[0]).toBe(from);
    const shownIn = windows[1]!;
    const page = bufferOf(s, s.windows.get(shownIn)!.buffer);
    expect(page.kind).toBe("page");
    expect(page.readOnly).toBe(true);
    expect(bufferName(s, page)).toBe("Pager");
    expect(step.effects).toContainEqual({
      type: "loadBuffer",
      buffer: page.number,
    });
    // Again, from any window: the window showing it is used, no other
    // split, the keys where they were.
    const elsewhere = must(goToWindow(s, windows[2]!));
    const again = must(
      openPage(elsewhere, { extension: "me/pager", title: "Pager" }),
    );
    expect(again.windows.size).toBe(s.windows.size);
    expect(currentWindow(again).id).toBe(windows[2]);
    expect(again.windows.get(shownIn)!.buffer).toBe(page.number);

    const r = parseSession(serializeSession(s), "/work").session;
    expect(bufferOf(r, page.number)).toMatchObject({
      kind: "page",
      page: { extension: "me/pager", title: "Pager" },
      readOnly: true,
    });
  });

  it("drops a stored page buffer that does not say whose it is", () => {
    const s = must(
      openPage(emptySession("/work").session, {
        extension: "me/pager",
        title: "Pager",
      }),
    );
    const stored = JSON.parse(serializeSession(s)) as {
      buffers: { kind: string; page?: unknown }[];
    };
    for (const b of stored.buffers) if (b.kind === "page") delete b.page;
    const r = parseSession(JSON.stringify(stored), "/work").session;
    expect([...r.buffers.values()].some((b) => b.kind === "page")).toBe(false);
  });
});
