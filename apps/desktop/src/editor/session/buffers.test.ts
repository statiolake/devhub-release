/**
 * Ported from devhubVim's `vimBuffers.test.ts` ("the list"), as model
 * tests over a session, plus numbering, the alternate buffer and `:bd`.
 */

import { describe, expect, it } from "vitest";
import {
  addBuffer,
  bufferTable,
  bufferFlags,
  deleteBuffers,
  editAlternate,
  editBuffer,
  edgeBuffer,
  findBuffer,
  formatBufferLine,
  listBuffers,
  noteCursors,
  setModified,
  stepBuffer,
  updateBuffer,
} from "./buffers";
import {
  bufferOf,
  currentWindow,
  emptySession,
  type BufferNumber,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { splitWindow } from "./windows";
import { tabNew } from "./tabs";

const start = (): Session => emptySession("/work").session;

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  expect(step.beep).toBeUndefined();
  return step.session;
}

function cursorAt(s: Session, line: number): Session {
  const p = { lineNumber: line, column: 1 };
  return noteCursors(s, currentWindow(s).id, {
    cursors: [{ head: p, anchor: p }],
    primary: 0,
  });
}

/**
 * devhubVim's list: 1 src/main.ts shown at line 12; 2 src/util.ts modified,
 * hidden, line 3; 3 README.md unlisted and unloaded; 4 wiped (numbers are
 * not reused); 5 src/main.test.ts not loaded, line 7; 6 a read-only one.
 * The current window shows 1, its alternate is 2.
 */
function theList(): Session {
  let s = start();
  s = must(openPath(s, { path: "src/main.ts" })); // the [No Name] buffer 1 takes it
  s = must(openPath(s, { path: "src/util.ts" }));
  s = cursorAt(s, 3);
  s = setModified(s, 2, true);
  s = must(openPath(s, { path: "README.md" }));
  s = cursorAt(s, 1);
  s = must(openPath(s, { path: "/work/tmp.txt" }));
  s = must(openPath(s, { path: "src/main.test.ts" }));
  s = cursorAt(s, 7);
  s = must(openPath(s, { path: "設定" }));
  s = updateBuffer(s, 6, { readOnly: true });
  s = must(deleteBuffers(s, { buffers: [5] }));
  s = must(deleteBuffers(s, { buffers: [4], wipe: true }));
  s = must(editBuffer(s, { buffer: 1 }));
  s = must(editBuffer(s, { buffer: 2 }));
  s = must(editBuffer(s, { buffer: 1 }));
  s = cursorAt(s, 12);
  // 3 unlisted and unloaded; 5 listed again but not loaded
  s = must(deleteBuffers(s, { buffers: [3] }));
  const five = bufferOf(s, 5);
  return {
    ...s,
    buffers: new Map(s.buffers).set(5, { ...five, listed: true }),
  };
}

describe("session buffers: numbers and names", () => {
  it("numbers are given once and never again; the same path is the same buffer", () => {
    let s = start();
    s = must(openPath(s, { path: "a.ts" }));
    expect(currentWindow(s).buffer).toBe(1); // the empty [No Name] took the file
    s = must(openPath(s, { path: "b.ts" }));
    expect(currentWindow(s).buffer).toBe(2);
    s = must(openPath(s, { path: "./x/../a.ts" }));
    expect(currentWindow(s).buffer).toBe(1);
    s = must(openPath(s, { path: "/work/b.ts" }));
    expect(currentWindow(s).buffer).toBe(2);
    s = must(deleteBuffers(s, { buffers: [1], wipe: true }));
    const again = addBuffer(s, "a.ts");
    expect(again.buffer).toBe(3);
  });

  it(":ls lines as Vim prints them: number, u % # a h - +, the name quoted, line N in column 40", () => {
    const s = theList();
    expect(listBuffers(s).map((b) => formatBufferLine(s, b))).toEqual([
      '  1 %a   "src/main.ts"                  行 12',
      '  2 #h + "src/util.ts"                  行 3',
      '  5      "src/main.test.ts"             行 7',
      '  6  h-  "設定"                         行 1',
    ]);
    expect(listBuffers(s, { bang: true }).map((b) => b.number)).toEqual([
      1, 2, 3, 5, 6,
    ]);
    expect(bufferFlags(s, bufferOf(s, 3))).toBe("u    ");
    expect(formatBufferLine(s, bufferOf(s, 3))).toBe(
      '  3u     "README.md"                    行 1',
    );
    // a name past column 40 still gets one blank; outside the root the full path
    const long = addBuffer(s, "a/very/long/path/to/some/file/deep/inside.ts");
    expect(
      formatBufferLine(long.session, bufferOf(long.session, long.buffer)),
    ).toBe('  7      "a/very/long/path/to/some/file/deep/inside.ts" 行 0');
    const outside = addBuffer(s, "/etc/hosts");
    expect(
      formatBufferLine(
        outside.session,
        bufferOf(outside.session, outside.buffer),
      ),
    ).toBe('  7      "/etc/hosts"                   行 0');
  });

  it(":ls marks a container file `c` (a sixth column), names it `container:/…` and keeps it with `:ls c` (CW6)", () => {
    const s = theList();
    const added = addBuffer(s, "/etc/hosts", "toolchain");
    const t = added.session;
    const entry = bufferOf(t, added.buffer);
    expect(formatBufferLine(t, entry)).toBe(
      '  7     c "container:/etc/hosts"        行 0',
    );
    expect(listBuffers(t, { flags: "c" }).map((b) => b.number)).toEqual([7]);
    expect(bufferTable(t, [entry]).rows[0].cells[2]).toEqual({
      text: "container",
      dim: true,
    });
    // The machine's /etc/hosts is another buffer; the container's is found again.
    expect(addBuffer(t, "/etc/hosts").buffer).toBe(8);
    expect(addBuffer(t, "/etc/hosts", "toolchain").buffer).toBe(7);
  });

  it(":ls {flags} keeps the buffers that have them all", () => {
    const s = theList();
    const nrs = (bang: boolean, flags: string) =>
      listBuffers(s, { bang, flags }).map((b) => b.number);
    expect(nrs(false, "+")).toEqual([2]);
    expect(nrs(false, "h")).toEqual([2, 6]);
    expect(nrs(false, "a")).toEqual([1]);
    expect(nrs(true, "u")).toEqual([3]);
    expect(nrs(false, "%")).toEqual([1]);
    expect(nrs(false, "#")).toEqual([2]);
    expect(nrs(false, "h+")).toEqual([2]);
    expect(nrs(false, "-")).toEqual([6]);
  });

  it("`a` is a window of any tab page", () => {
    let s = theList();
    s = must(tabNew(s, { buffer: 5 }));
    s = must(tabNew(s));
    // the new page's window starts with the alternate of the one it came from
    expect(bufferFlags(s, bufferOf(s, 5))).toBe(" #a  ");
    expect(bufferFlags(s, bufferOf(s, 1))).toBe("  a  ");
  });
});

describe("session buffers: :b, :bn, :bp, CTRL-^", () => {
  it(":b {N}, %, #, and a name as Vim matches it: anywhere, then at the start, at the end, whole; listed before unlisted; E86 E93 E94 E23", () => {
    const s = theList();
    const find = (arg: string, ignoreCase = false) => {
      const found = findBuffer(s, arg, { ignoreCase });
      return found.error ?? found.buffer;
    };
    expect(find("5")).toBe(5);
    expect(find("4")).toBe("E86: バッファ 4 はありません");
    expect(find("%")).toBe(1);
    expect(find("#")).toBe(2);
    expect(find("util")).toBe(2);
    // "main" is in two names: the start does not decide, nor the end; the whole name does not match
    expect(find("main")).toBe("E93: main に当たるバッファが複数あります");
    expect(find("main.ts")).toBe(1);
    expect(find("test")).toBe(5);
    expect(find("src/*test*")).toBe(5);
    expect(find("/work/src/util")).toBe(2);
    // an unlisted buffer only when no listed one matches
    expect(find("README")).toBe(3);
    expect(find("readme")).toBe("E94: readme に当たるバッファはありません");
    expect(find("readme", true)).toBe(3);
    // a buffer without a file has no name to match
    expect(find("No Name")).toBe("E94: No Name に当たるバッファはありません");
    const lone = start();
    expect(findBuffer(lone, "#")).toEqual({
      error: "E23: 直前のファイルがありません",
    });
  });

  it(":bn :bp [N] go round the listed buffers in number order; :bf :bl; E85 with none", () => {
    const s = theList(); // listed 1 2 5 6, current 1
    const from = (b: BufferNumber, by: number) =>
      stepBuffer(must(editBuffer(s, { buffer: b })), by).buffer;
    expect(from(1, 1)).toBe(2);
    expect(from(2, 1)).toBe(5);
    expect(from(6, 1)).toBe(1);
    expect(from(1, -1)).toBe(6);
    expect(from(1, 3)).toBe(6);
    expect(from(1, -5)).toBe(6);
    // from an unlisted buffer, as if it were in the list
    const unlisted = {
      ...s,
      windows: new Map(s.windows).set(currentWindow(s).id, {
        ...currentWindow(s),
        buffer: 3,
      }),
    };
    expect(stepBuffer(unlisted, 1).buffer).toBe(5);
    expect(stepBuffer(unlisted, -1).buffer).toBe(2);
    expect(edgeBuffer(s, false).buffer).toBe(1);
    expect(edgeBuffer(s, true).buffer).toBe(6);
    const none = {
      ...s,
      buffers: new Map(
        [...s.buffers].map(([n, b]) => [n, { ...b, listed: false }]),
      ),
    };
    expect(stepBuffer(none, 1)).toEqual({
      error: "E85: バッファがありません",
    });
    expect(edgeBuffer(none, true)).toEqual({
      error: "E85: バッファがありません",
    });
  });

  it("each window has its own alternate; a split starts with its window's; CTRL-^ goes there and back", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    s = must(openPath(s, { path: "b" }));
    expect(currentWindow(s).alternate).toBe(1);
    s = must(splitWindow(s, { side: "above" }));
    const top = currentWindow(s).id;
    expect(currentWindow(s)).toMatchObject({ buffer: 2, alternate: 1 });
    s = must(openPath(s, { path: "c" }));
    expect(currentWindow(s)).toMatchObject({ buffer: 3, alternate: 2 });
    s = must(editAlternate(s));
    expect(currentWindow(s)).toMatchObject({
      id: top,
      buffer: 2,
      alternate: 3,
    });
    // the other window kept its own
    const other = [...s.windows.values()].find((w) => w.id !== top);
    expect(other).toMatchObject({ buffer: 2, alternate: 1 });
    expect(editAlternate(start()).error).toBe(
      "E23: 直前のファイルがありません",
    );
  });

  it(":b of an unlisted buffer lists it again; a window comes back to its cursors in a buffer", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    s = cursorAt(s, 5);
    s = must(openPath(s, { path: "b" }));
    s = must(deleteBuffers(s, { buffers: [1] }));
    expect(bufferOf(s, 1)).toMatchObject({ listed: false, loaded: false });
    const step = editBuffer(s, { buffer: 1 });
    expect(step.effects).toEqual([{ type: "loadBuffer", buffer: 1 }]);
    expect(bufferOf(step.session, 1)).toMatchObject({
      listed: true,
      loaded: true,
    });
    expect(
      currentWindow(step.session).cursorsByBuffer.get(1)?.cursors[0].head,
    ).toEqual({
      lineNumber: 5,
      column: 1,
    });
  });
});

describe("session buffers: :bd :bw", () => {
  it(":bd of a modified buffer needs !, which drops its changes (E89); :bd again is E516", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    s = must(openPath(s, { path: "b" }));
    s = setModified(s, 1, true);
    expect(deleteBuffers(s, { buffers: [1] }).error).toBe(
      "E89: バッファ 1 に保存していない変更があります (! を付けると変更を破棄します)",
    );
    const done = deleteBuffers(s, { buffers: [1], force: true });
    expect(done.effects).toEqual([
      { type: "unloadBuffer", buffer: 1, discard: true },
    ]);
    s = must(done);
    expect(bufferOf(s, 1)).toMatchObject({
      listed: false,
      loaded: false,
      modified: false,
    });
    expect(deleteBuffers(s, { buffers: [1] }).error).toBe(
      "E516: 削除するバッファがありません",
    );
  });

  it(":bd closes every window on the buffer, the current one included, in every tab page", () => {
    let s = start();
    s = must(openPath(s, { path: "a" })); // 1
    s = must(openPath(s, { path: "b" })); // 2, alternate 1
    s = must(splitWindow(s, { side: "above", buffer: 1 })); // window 2 on a
    s = must(tabNew(s, { buffer: 2 })); // window 3 on b, its own tab
    s = must(splitWindow(s, { side: "left", buffer: 1 })); // window 4 on a
    s = must(openPath(s, { path: "c" })); // window 4 on c (3), alternate 2
    // from window 1 (first tab), :bd b
    s = { ...s, currentTab: 0 };
    s = {
      ...s,
      tabPages: s.tabPages.map((t, i) => (i === 0 ? { ...t, current: 1 } : t)),
    };
    const step = deleteBuffers(s, { buffers: [2] });
    s = must(step);
    expect(step.effects).toEqual([
      { type: "closeWindow", window: 1 },
      { type: "closeWindow", window: 3 },
      { type: "unloadBuffer", buffer: 2, discard: false },
    ]);
    expect(s.tabPages).toHaveLength(2);
    expect(currentWindow(s)).toMatchObject({ id: 2, buffer: 1 });
    expect([...s.windows.keys()].sort()).toEqual([2, 4]);
  });

  it(":bd in a split closes the split; in the last window it shows another buffer", () => {
    let s = start();
    s = must(openPath(s, { path: "a" })); // 1
    s = must(splitWindow(s, { side: "above", buffer: 1 })); // window 2 on a
    s = must(openPath(s, { path: "b" })); // window 2 on b (2)
    let step = deleteBuffers(s, { buffers: [2] });
    s = must(step);
    expect(step.effects).toEqual([
      { type: "closeWindow", window: 2 },
      { type: "unloadBuffer", buffer: 2, discard: false },
    ]);
    expect([...s.windows.keys()]).toEqual([1]);
    expect(currentWindow(s)).toMatchObject({ id: 1, buffer: 1 });
    // The last window stays, on another buffer.
    s = must(openPath(s, { path: "c" })); // 3, alternate 1
    step = deleteBuffers(s, { buffers: [3] });
    s = must(step);
    expect([...s.windows.keys()]).toEqual([1]);
    expect(currentWindow(s)).toMatchObject({ id: 1, buffer: 1 });
  });

  it(":bd of the last buffer leaves the last window on a new empty buffer; :bw forgets the number", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    const step = deleteBuffers(s, { buffers: [1], wipe: true });
    s = must(step);
    expect(step.effects).toEqual([
      { type: "loadBuffer", buffer: 2 },
      { type: "unloadBuffer", buffer: 1, discard: false },
      { type: "wipeBuffer", buffer: 1 },
    ]);
    expect(s.buffers.has(1)).toBe(false);
    expect(currentWindow(s)).toMatchObject({ buffer: 2, alternate: undefined });
    expect(bufferOf(s, 2).kind).toBe("untitled");
  });

  it("several buffers one after another; the first that fails stops it, the ones before stay deleted", () => {
    let s = start();
    for (const p of ["a", "b", "c"]) s = must(openPath(s, { path: p }));
    s = setModified(s, 2, true);
    const step = deleteBuffers(s, { buffers: [1, 2, 3] });
    expect(step.error).toMatch(/^E89: バッファ 2 /u);
    expect(bufferOf(step.session, 1).listed).toBe(false);
    expect(bufferOf(step.session, 3).listed).toBe(true);
  });

  it("with three cursors noted, :ls says the primary's line", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    const at = (line: number) => ({
      head: { lineNumber: line, column: 1 },
      anchor: { lineNumber: line, column: 1 },
    });
    s = noteCursors(s, currentWindow(s).id, {
      cursors: [at(2), at(4), at(9)],
      primary: 1,
    });
    expect(formatBufferLine(s, bufferOf(s, 1))).toMatch(/行 4$/u);
    // the window keeps all three for when it comes back
    s = must(openPath(s, { path: "b" }));
    s = must(editAlternate(s));
    expect(currentWindow(s).cursorsByBuffer.get(1)?.cursors).toHaveLength(3);
  });
});
