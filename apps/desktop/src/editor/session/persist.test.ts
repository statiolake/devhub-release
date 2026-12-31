import { windowsGivenIds } from "../../model/editorSessionFile";
import { oneCaret } from "../core/types";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { addList, deleteBuffers, noteCursors } from "./buffers";
import { setModified } from "./session.testKit";
import { must, oneWindow, madeWindow, aWindow } from "../core/tree.testKit";
import { bufferName, bufferOf, type Session, isModified } from "./model";
import { openPath } from "./open";
import { parseSession, serializeSession } from "./persist";
import { windowsTold } from "./windows";
import { keptWindows } from "../../model/editorSession";

function sample(): Session {
  let s = oneWindow();
  s = must(openPath(s, { file: machineFile("a") }));
  s = madeWindow(s, { from: aWindow(1) });
  s = must(openPath(s, { file: machineFile("b") }));
  const at = { lineNumber: 7, column: 2 };
  s = noteCursors(s, aWindow(2), oneCaret(at));
  s = madeWindow(s, { from: aWindow(2) });
  s = must(openPath(s, { file: machineFile("c") }));
  s = must(openPath(s, { file: machineFile("d") }));
  s = must(openPath(s, { file: machineFile("c") })); // window 3 back on c
  s = must(deleteBuffers(s, { buffers: [4] })); // unlisted, kept
  s = setModified(s, 3, true);
  return s;
}

/** `raw` as a DevHub whose windows were their numbers wrote it, with `more`. */
function writtenBefore(raw: string, version: number, more: object): string {
  const stored = JSON.parse(raw) as {
    windows: { id: string; number: number }[];
  };
  return JSON.stringify({
    ...stored,
    version,
    windows: stored.windows.map(({ number, id: _id, ...rest }) => ({
      ...rest,
      id: number,
    })),
    ...more,
  });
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
        b.file?.path,
        b.listed,
        b.loaded,
        isModified(b),
      ]),
    ).toEqual([
      [1, "/work/a", true, true, false],
      [2, "/work/b", true, true, false],
      [3, "/work/c", true, true, false],
      [4, "/work/d", false, false, false],
    ]);
    expect(r.buffers.get(2)?.lastCursor).toEqual({ lineNumber: 7, column: 2 });
    expect(step.effects).toEqual([
      { type: "loadBuffer", bufferId: 1 },
      { type: "openWindow", windowId: aWindow(1) },
      { type: "loadBuffer", bufferId: 2 },
      { type: "openWindow", windowId: aWindow(2) },
      { type: "loadBuffer", bufferId: 3 },
      { type: "openWindow", windowId: aWindow(3) },
    ]);
  });

  it("junk is dropped: no file, nonsense, a bad version give the empty editor", () => {
    for (const raw of [
      undefined,
      "nonsense",
      "[]",
      '{"version": 4}',
      '{"version": 5}',
    ]) {
      const step = parseSession(raw, "/work");
      expect(step.session.buffers.size).toBe(0);
      expect(step.session.windows.size).toBe(0);
      expect(step.session.next).toEqual({ buffer: 1, window: 1 });
      expect(step.effects).toEqual([]);
    }
  });

  it("an older DevHub's session (version 2) keeps its buffers and windows, each window given an id, its number kept; its tab pages are not read", () => {
    const old = writtenBefore(serializeSession(sample()), 2, {
      tabs: [{ layout: { kind: "window", window: 1 }, current: 1 }],
      currentTab: 0,
    });
    const r = parseSession(windowsGivenIds(old), "/work").session;
    expect([...r.windows.values()].map((one) => one.number)).toEqual([1, 2, 3]);
    expect(new Set(r.windows.keys()).size).toBe(3);
    expect(r.buffers.size).toBe(4);
  });

  it("what is unsound goes and the rest stays; numbers never go back", () => {
    const stored = JSON.parse(serializeSession(sample())) as {
      next: { buffer: number };
      buffers: unknown[];
      windows: { buffer: number }[];
    };
    stored.next.buffer = 2; // lower than a number in the list
    stored.buffers.push({ number: "x" }, { number: 9, kind: "file" }); // no path
    stored.windows[2].buffer = 99; // window 3 shows a buffer that is not there
    const r = parseSession(JSON.stringify(stored), "/work").session;
    expect(r.next.buffer).toBe(5);
    expect(r.buffers.has(9)).toBe(false);
    expect(r.windows.has(aWindow(3))).toBe(false);
    expect([...r.windows.keys()]).toEqual([aWindow(1), aWindow(2)]);
    // The window's number is not given again either.
    expect(r.next.window).toBe(4);
  });
});

describe("the windows main reads of a kept session", () => {
  it("are what its page tells the tree once it has started: names, the file tree, where each file lives", () => {
    let s = oneWindow();
    s = must(openPath(s, { file: machineFile("src/a.ts") }));
    s = madeWindow(s, { from: aWindow(1) });
    s = must(openPath(s, { file: { on: "toolchain", path: "/usr/lib/b.rs" } }));
    s = madeWindow(s, { from: aWindow(1) });
    s = {
      ...s,
      buffers: new Map(s.buffers).set(8, {
        number: 8,
        kind: "files",
        listed: false,
        loaded: true,
        readOnly: true,
      }),
      windows: new Map(s.windows).set(aWindow(9), {
        id: aWindow(9),
        number: 9,
        bufferId: 8,
        cursorsByBuffer: new Map(),
      }),
    };
    const raw = serializeSession(s);
    const kept = keptWindows(raw, "/work", new Set());
    expect(kept).toEqual(windowsTold(must(parseSession(raw, "/work"))));
    expect(kept).toEqual([
      {
        id: aWindow(1),
        number: 1,
        label: "src/a.ts",
        bufferId: 1,
        file: machineFile("/work/src/a.ts"),
      },
      {
        id: aWindow(2),
        number: 2,
        label: "[コンテナ] /usr/lib/b.rs",
        bufferId: 2,
        file: { on: "toolchain", path: "/usr/lib/b.rs" },
      },
      {
        id: aWindow(3),
        number: 3,
        label: "src/a.ts",
        bufferId: 1,
        file: machineFile("/work/src/a.ts"),
      },
      {
        id: aWindow(9),
        number: 9,
        label: "ファイルツリー",
        bufferId: 8,
        files: true,
      },
    ]);
    // What hot exit keeps is modified when the page starts again.
    expect(
      keptWindows(raw, "/work", new Set([2])).filter((one) => one.modified),
    ).toEqual([expect.objectContaining({ id: aWindow(2) })]);
  });

  it("are those the page restores and no other", () => {
    const stored = JSON.parse(serializeSession(sample())) as {
      buffers: { number: number; path?: string }[];
    };
    delete stored.buffers[0]!.path;
    const raw = JSON.stringify(stored);
    const restored = [...must(parseSession(raw, "/work")).windows.keys()];
    expect(keptWindows(raw, "/work", new Set()).map((one) => one.id)).toEqual(
      restored,
    );
    expect(restored).not.toContain(aWindow(1));
    expect(keptWindows("nonsense", "/work", new Set())).toEqual([]);
  });
});

describe("a container file's buffer", () => {
  it("keeps its side across a round trip, apart from the machine's file of its path; version 1 still reads", () => {
    let s = oneWindow();
    s = must(openPath(s, { file: { on: "toolchain", path: "/usr/lib/x.rs" } }));
    s = madeWindow(s, { from: aWindow(1) });
    s = must(openPath(s, { file: machineFile("/usr/lib/x.rs") }));
    const raw = serializeSession(s);
    const r = parseSession(raw, "/work").session;
    expect(
      [...r.buffers.values()].map((b) => [b.number, b.file?.path, b.file?.on]),
    ).toEqual([
      [1, "/usr/lib/x.rs", "toolchain"],
      [2, "/usr/lib/x.rs", "machine"],
    ]);
    const stored = JSON.parse(raw) as {
      version: number;
      buffers: { on?: string }[];
    };
    expect(stored.version).toBe(4);
    // A version-1 session (before container files) keeps its buffers.
    const { on: _on, ...machine } = stored.buffers[0];
    const one = parseSession(
      windowsGivenIds(
        writtenBefore(raw, 1, {
          buffers: [machine, ...stored.buffers.slice(1)],
        }),
      ),
      "/work",
    ).session;
    expect(one.buffers.get(1)?.file?.path).toBe("/usr/lib/x.rs");
    expect(one.buffers.get(1)?.file?.on).toBe("machine");
    // A side that is not one drops the buffer.
    stored.buffers[0].on = "elsewhere";
    expect(
      parseSession(JSON.stringify(stored), "/work").session.buffers.get(1),
    ).toBeUndefined();
  });
});

describe("a list buffer", () => {
  function withList(): { s: Session; buffer: number } {
    const s = oneWindow();
    const added = addList(must(openPath(s, { file: machineFile("a") })), {
      title: "Grep: foo",
      text: "a.ts:1:2: foo\nb.ts:3:1: foo",
    });
    return {
      s: madeWindow(added.session, {
        on: { kind: "buffer", bufferId: added.bufferId },
        from: aWindow(1),
      }),
      buffer: added.bufferId,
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

  it("survives a round trip: its kind, title, text and read-only", () => {
    const { s, buffer } = withList();
    const r = parseSession(serializeSession(s), "/work").session;
    const entry = bufferOf(r, buffer);
    expect(entry).toMatchObject({
      kind: "list",
      readOnly: true,
      loaded: true,
      list: {
        title: "Grep: foo",
        text: "a.ts:1:2: foo\nb.ts:3:1: foo",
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
    expect([...r.windows.values()].map((w) => w.bufferId)).not.toContain(
      buffer,
    );
  });
});

describe("a stored page buffer", () => {
  it("is dropped, with its windows: a page is a pane of its own now", () => {
    const s = oneWindow("a");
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
