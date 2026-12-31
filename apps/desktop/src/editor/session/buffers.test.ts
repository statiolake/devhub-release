import { ok as found, refused } from "../../model/result";
import { oneCaret } from "../core/types";
import { coded } from "../../model/vimErrors";
import type { BufferId } from "../core/types";
import type { BufferStart } from "../../model/editorIds";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import {
  addBuffer,
  bufferFlags,
  deleteBuffers,
  alternateBuffer,
  editBuffer,
  edgeBuffer,
  findBuffer,
  formatBufferLine,
  listBuffers,
  noteCursors,
  stepBuffer,
  updateBuffer,
} from "./buffers";
import { setModified } from "./session.testKit";
import { bufferOf, currentWindow, type Session } from "./model";
import { openPath } from "./open";
import { goToWindow } from "./windows";
import { must, oneWindow, madeWindow, aWindow } from "../core/tree.testKit";

const start = (): Session => oneWindow();

function windowOn(s: Session, on: BufferStart): Session {
  return madeWindow(s, { on, from: currentWindow(s).id });
}

function cursorAt(s: Session, line: number): Session {
  const at = { lineNumber: line, column: 1 };
  return noteCursors(s, currentWindow(s).id, oneCaret(at));
}

/**
 * The list: 1 src/main.ts shown at line 12; 2 src/util.ts modified,
 * hidden, line 3; 3 README.md unlisted and unloaded; 4 wiped (numbers are
 * not reused); 5 src/main.test.ts not loaded, line 7; 6 a read-only one.
 * The current window shows 1, its alternate is 2.
 */
function theList(): Session {
  let s = start();
  s = must(openPath(s, { file: machineFile("src/main.ts") })); // the [無名] buffer 1 takes it
  s = must(openPath(s, { file: machineFile("src/util.ts") }));
  s = cursorAt(s, 3);
  s = setModified(s, 2, true);
  s = must(openPath(s, { file: machineFile("README.md") }));
  s = cursorAt(s, 1);
  s = must(openPath(s, { file: machineFile("/work/tmp.txt") }));
  s = must(openPath(s, { file: machineFile("src/main.test.ts") }));
  s = cursorAt(s, 7);
  s = must(openPath(s, { file: machineFile("設定") }));
  s = updateBuffer(s, 6, { readOnly: true });
  s = must(deleteBuffers(s, { buffers: [5] }));
  s = must(deleteBuffers(s, { buffers: [4], wipe: true }));
  s = must(editBuffer(s, { bufferId: 1 }));
  s = must(editBuffer(s, { bufferId: 2 }));
  s = must(editBuffer(s, { bufferId: 1 }));
  s = cursorAt(s, 12);
  // 3 unlisted and unloaded; 5 listed again but not loaded
  s = must(deleteBuffers(s, { buffers: [3] }));
  const five = bufferOf(s, 5);
  return {
    ...s,
    buffers: new Map(s.buffers).set(5, { ...five, listed: true }),
  };
}

function alternateOf(s: Session): BufferId {
  const alternate = alternateBuffer(s);
  if (alternate.kind === "refused") throw new Error(alternate.refusal.words);
  return alternate.value;
}

describe("session buffers: numbers and names", () => {
  it("numbers are given once and never again; the same path is the same buffer", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a.ts") }));
    expect(currentWindow(s).bufferId).toBe(1); // the empty [無名] took the file
    s = must(openPath(s, { file: machineFile("b.ts") }));
    expect(currentWindow(s).bufferId).toBe(2);
    s = must(openPath(s, { file: machineFile("./x/../a.ts") }));
    expect(currentWindow(s).bufferId).toBe(1);
    s = must(openPath(s, { file: machineFile("/work/b.ts") }));
    expect(currentWindow(s).bufferId).toBe(2);
    s = must(deleteBuffers(s, { buffers: [1], wipe: true }));
    const again = addBuffer(s, machineFile("a.ts"));
    expect(again.bufferId).toBe(3);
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
    const long = addBuffer(
      s,
      machineFile("a/very/long/path/to/some/file/deep/inside.ts"),
    );
    expect(
      formatBufferLine(long.session, bufferOf(long.session, long.bufferId)),
    ).toBe('  7      "a/very/long/path/to/some/file/deep/inside.ts" 行 0');
    const outside = addBuffer(s, machineFile("/etc/hosts"));
    expect(
      formatBufferLine(
        outside.session,
        bufferOf(outside.session, outside.bufferId),
      ),
    ).toBe('  7      "/etc/hosts"                   行 0');
  });

  it(":ls marks a container file `c` (a sixth column), names it `container:/…` and keeps it with `:ls c`", () => {
    const s = theList();
    const added = addBuffer(s, { on: "toolchain", path: "/etc/hosts" });
    const t = added.session;
    const entry = bufferOf(t, added.bufferId);
    expect(formatBufferLine(t, entry)).toBe(
      '  7     c "container:/etc/hosts"        行 0',
    );
    expect(listBuffers(t, { flags: "c" }).map((b) => b.number)).toEqual([7]);
    // The machine's /etc/hosts is another buffer; the container's is found again.
    expect(addBuffer(t, machineFile("/etc/hosts")).bufferId).toBe(8);
    expect(addBuffer(t, { on: "toolchain", path: "/etc/hosts" }).bufferId).toBe(
      7,
    );
  });

  it(":ls {flags} keeps the buffers that have them all", () => {
    const s = theList();
    const nrs = (bang: boolean, flags: string) =>
      listBuffers(s, { bang, flags }).map((b) => b.number);
    expect(nrs(false, "+")).toEqual([2]);
    expect(nrs(false, "h")).toEqual([2, 6]);
    expect(nrs(false, "a")).toEqual([1]);
    expect(nrs(true, "u")).toEqual([3]);
    // `u` asks for them itself, and what is no flag keeps all.
    expect(nrs(false, "u")).toEqual([3]);
    expect(nrs(false, "=")).toEqual([6]);
    expect(nrs(false, "x+ ")).toEqual([2]);
    expect(nrs(false, "%")).toEqual([1]);
    expect(nrs(false, "#")).toEqual([2]);
    expect(nrs(false, "h+")).toEqual([2]);
    expect(nrs(false, "-")).toEqual([6]);
  });

  it("`a` is a window of any place", () => {
    let s = theList();
    s = windowOn(s, { kind: "buffer", bufferId: 5 });
    s = windowOn(s, { kind: "new" });
    // the new window starts with the alternate of the one it came from
    expect(bufferFlags(s, bufferOf(s, 5))).toBe(" #a  ");
    expect(bufferFlags(s, bufferOf(s, 1))).toBe("  a  ");
  });
});

describe("session buffers: :b, :bn, :bp, CTRL-^", () => {
  it(":b {N}, %, #, and a name as Vim matches it: anywhere, then at the start, at the end, whole; listed before unlisted; E86 E93 E94 E23", () => {
    const s = theList();
    const find = (arg: string) => {
      const found = findBuffer(s, arg);
      return found.kind === "ok" ? found.value : found.refusal.code;
    };
    expect(find("5")).toBe(5);
    expect(find("4")).toBe("E86");
    expect(find("%")).toBe(1);
    expect(find("#")).toBe(2);
    expect(find("util")).toBe(2);
    // "main" is in two names: the start does not decide, nor the end; the whole name does not match
    expect(find("main")).toBe("E93");
    expect(find("main.ts")).toBe(1);
    expect(find("test")).toBe(5);
    expect(find("src/*test*")).toBe(5);
    expect(find("/work/src/util")).toBe(2);
    // an unlisted buffer only when no listed one matches
    expect(find("README")).toBe(3);
    expect(find("readme")).toBe("E94");
    // a buffer without a file has no name to match
    expect(find("No Name")).toBe("E94");
    const lone = start();
    expect(findBuffer(lone, "#")).toEqual(
      refused(coded("E23", "直前のファイルがありません")),
    );
  });

  it(":bn :bp [N] go round the listed buffers in number order; :bf :bl; E85 with none", () => {
    const s = theList(); // listed 1 2 5 6, current 1
    const from = (b: BufferId, by: number) =>
      stepBuffer(must(editBuffer(s, { bufferId: b })), by);
    expect(from(1, 1)).toEqual(found(2));
    expect(from(2, 1)).toEqual(found(5));
    expect(from(6, 1)).toEqual(found(1));
    expect(from(1, -1)).toEqual(found(6));
    expect(from(1, 3)).toEqual(found(6));
    expect(from(1, -5)).toEqual(found(6));
    // from an unlisted buffer, as if it were in the list
    const unlisted = {
      ...s,
      windows: new Map(s.windows).set(currentWindow(s).id, {
        ...currentWindow(s),
        bufferId: 3,
      }),
    };
    expect(stepBuffer(unlisted, 1)).toEqual(found(5));
    expect(stepBuffer(unlisted, -1)).toEqual(found(2));
    expect(edgeBuffer(s, false)).toEqual(found(1));
    expect(edgeBuffer(s, true)).toEqual(found(6));
    const none = {
      ...s,
      buffers: new Map(
        [...s.buffers].map(([n, b]) => [n, { ...b, listed: false }]),
      ),
    };
    expect(stepBuffer(none, 1)).toEqual(
      refused(coded("E85", "バッファがありません")),
    );
    expect(edgeBuffer(none, true)).toEqual(
      refused(coded("E85", "バッファがありません")),
    );
  });

  it("each window has its own alternate; a split starts with its window's; CTRL-^ goes there and back", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    expect(currentWindow(s).alternate).toBe(1);
    s = windowOn(s, { kind: "buffer", bufferId: 2 }); // the tree's window for a split of it
    const top = currentWindow(s).id;
    expect(currentWindow(s)).toMatchObject({ bufferId: 2, alternate: 1 });
    s = must(openPath(s, { file: machineFile("c") }));
    expect(currentWindow(s)).toMatchObject({ bufferId: 3, alternate: 2 });
    s = must(editBuffer(s, { bufferId: alternateOf(s) }));
    expect(currentWindow(s)).toMatchObject({
      id: top,
      bufferId: 2,
      alternate: 3,
    });
    // the other window kept its own
    const other = [...s.windows.values()].find((w) => w.id !== top);
    expect(other).toMatchObject({ bufferId: 2, alternate: 1 });
    expect(alternateBuffer(start())).toEqual(
      refused(coded("E23", "直前のファイルがありません")),
    );
  });

  it(":b of an unlisted buffer lists it again; a window comes back to its cursors in a buffer", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a") }));
    s = cursorAt(s, 5);
    s = must(openPath(s, { file: machineFile("b") }));
    s = must(deleteBuffers(s, { buffers: [1] }));
    expect(bufferOf(s, 1)).toMatchObject({ listed: false, loaded: false });
    const step = editBuffer(s, { bufferId: 1 });
    expect(step.effects).toEqual([{ type: "loadBuffer", bufferId: 1 }]);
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
    s = must(openPath(s, { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = setModified(s, 1, true);
    expect(deleteBuffers(s, { buffers: [1] }).error).toEqual(
      coded(
        "E89",
        '"a" に保存していない変更があります（! を付けると変更を破棄します）',
      ),
    );
    const done = deleteBuffers(s, { buffers: [1], force: true });
    expect(done.effects).toEqual([
      { type: "unloadBuffer", bufferId: 1, discard: true },
    ]);
    s = must(done);
    expect(bufferOf(s, 1)).toMatchObject({
      listed: false,
      loaded: false,
      text: undefined,
    });
    expect(deleteBuffers(s, { buffers: [1] }).error).toEqual(
      coded("E516", "削除するバッファがありません"),
    );
  });

  it(":bd: every window on the buffer shows another, the current one included; no place closes", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a") })); // 1
    s = must(openPath(s, { file: machineFile("b") })); // 2, alternate 1
    s = windowOn(s, { kind: "buffer", bufferId: 1 }); // window 2 on a
    s = windowOn(s, { kind: "buffer", bufferId: 2 }); // window 3 on b
    s = must(openPath(s, { file: machineFile("c") })); // window 3 on c (3), alternate 2
    s = must(goToWindow(s, aWindow(1), { place: false }));
    const step = deleteBuffers(s, { buffers: [2] });
    s = must(step);
    expect(step.effects).toEqual([
      { type: "unloadBuffer", bufferId: 2, discard: false },
    ]);
    expect([...s.windows.keys()].sort()).toEqual([
      aWindow(1),
      aWindow(2),
      aWindow(3),
    ]);
    expect(currentWindow(s)).toMatchObject({ id: aWindow(1), bufferId: 1 });
    expect(s.windows.get(aWindow(3))?.bufferId).toBe(3);
  });

  it(":bd in the only window shows another buffer", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a") })); // 1
    s = must(openPath(s, { file: machineFile("c") })); // 2, alternate 1
    const step = deleteBuffers(s, { buffers: [2] });
    s = must(step);
    expect([...s.windows.keys()]).toEqual([aWindow(1)]);
    expect(currentWindow(s)).toMatchObject({ id: aWindow(1), bufferId: 1 });
  });

  it(":bd of the last buffer leaves the last window on a new empty buffer; :bw forgets the number", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a") }));
    const step = deleteBuffers(s, { buffers: [1], wipe: true });
    s = must(step);
    expect(step.effects).toEqual([
      { type: "loadBuffer", bufferId: 2 },
      { type: "unloadBuffer", bufferId: 1, discard: false },
      { type: "wipeBuffer", bufferId: 1 },
    ]);
    expect(s.buffers.has(1)).toBe(false);
    expect(currentWindow(s)).toMatchObject({
      bufferId: 2,
      alternate: undefined,
    });
    expect(bufferOf(s, 2).kind).toBe("untitled");
  });

  it("several buffers one after another; the first that fails stops it, the ones before stay deleted", () => {
    let s = start();
    for (const p of ["a", "b", "c"])
      s = must(openPath(s, { file: machineFile(p) }));
    s = setModified(s, 2, true);
    const step = deleteBuffers(s, { buffers: [1, 2, 3] });
    expect(step.error?.words).toMatch(/^"b" /u);
    expect(bufferOf(step.session, 1).listed).toBe(false);
    expect(bufferOf(step.session, 3).listed).toBe(true);
  });

  it("with three cursors noted, :ls says the primary's line", () => {
    let s = start();
    s = must(openPath(s, { file: machineFile("a") }));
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
    s = must(openPath(s, { file: machineFile("b") }));
    s = must(editBuffer(s, { bufferId: alternateOf(s) }));
    expect(currentWindow(s).cursorsByBuffer.get(1)?.cursors).toHaveLength(3);
  });
});
