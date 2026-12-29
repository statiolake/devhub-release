/** Hot exit's page half: placing the kept buffers in the session, and how a kept file comes back. */

import { anEditorHotExitBufferWire } from "../../ipc/editorHotExit.testKit";
import { machineFile } from "../../model/workspaceFile";
import { must, oneWindow } from "../core/tree.testKit";
import { describe, expect, it } from "vitest";
import type { EditorHotExitBufferWire } from "../../ipc/editorHotExit";
import type { EditorFileReadWire } from "../../ipc/editorFiles";
import { addUntitled } from "../session/buffers";
import { type Session } from "../session/model";
import { openPath } from "../session/open";
import { parseSession, serializeSession } from "../session/persist";
import {
  backupDelayMs,
  hotExitBackup,
  keptBackup,
  placeHotExit,
  restoreFile,
} from "./hotExit";

const at = (lineNumber: number, column: number) => ({ lineNumber, column });

const file = (
  number: number,
  path: string,
  extra: Partial<EditorHotExitBufferWire> = {},
): EditorHotExitBufferWire =>
  anEditorHotExitBufferWire({
    number,
    kind: "file",
    file: machineFile(path),
    text: "kept\n",
    base: "h1",
    encoding: "utf-8",
    cursor: at(1, 2),
    ...extra,
  });

/** a (shown), b (hidden, not loaded after a restart), and an untitled buffer 3 (hidden). */
function restarted(): Session {
  let s = oneWindow();
  s = must(openPath(s, { file: machineFile("a") }));
  s = must(openPath(s, { file: machineFile("b") }));
  s = addUntitled(s).session;
  s = must(openPath(s, { file: machineFile("a") }));
  return must(parseSession(serializeSession(s), "/work"));
}

describe("placing the kept buffers", () => {
  it("a kept buffer the session shows is its own, loaded already", () => {
    const s = restarted();
    const { step, placed } = placeHotExit(s, [file(1, "/work/a")]);
    expect(step.effects).toEqual([]);
    expect([...placed.keys()]).toEqual([1]);
    expect(step.session.buffers.get(1)?.loaded).toBe(true);
  });

  it("a kept buffer no window shows is loaded, so the next list still has it", () => {
    const s = restarted();
    expect(s.buffers.get(2)?.loaded).toBe(false);
    const untitled: EditorHotExitBufferWire = anEditorHotExitBufferWire({
      number: 3,
      kind: "untitled",
      encoding: "utf-8",
      cursor: at(1, 7),
    });
    const { step, placed } = placeHotExit(s, [file(2, "/work/b"), untitled]);
    expect(step.effects).toEqual([
      { type: "loadBuffer", buffer: 2 },
      { type: "loadBuffer", buffer: 3 },
    ]);
    expect(placed.get(3)).toBe(untitled);
    expect(step.session.buffers.get(2)?.loaded).toBe(true);
    expect(step.session.buffers.get(3)?.loaded).toBe(true);
    // Where a window showing it starts, without cursors of its own there.
    expect(step.session.buffers.get(3)?.lastCursor).toEqual(at(1, 7));
  });

  it("a kept buffer whose number is another buffer now goes by its path, else is added", () => {
    const s = restarted();
    const { step, placed } = placeHotExit(s, [
      // Number 1 is a now: b is found by its path.
      file(1, "/work/b"),
      file(2, "/work/new.txt", { cursor: at(4, 1) }),
      { ...file(1, "/x"), kind: "untitled", file: undefined },
    ]);
    expect([...placed.keys()]).toEqual([2, 4, 5]);
    const added = step.session.buffers.get(4);
    expect(added).toMatchObject({
      kind: "file",
      file: machineFile("/work/new.txt"),
      listed: true,
      loaded: true,
      lastCursor: at(4, 1),
    });
    expect(step.session.buffers.get(5)?.kind).toBe("untitled");
    expect(step.session.next.buffer).toBe(6);
  });

  it("a kept container file is that file again, never the machine's of its path", () => {
    let s = oneWindow();
    s = must(openPath(s, { file: machineFile("/etc/hosts") }));
    s = must(parseSession(serializeSession(s), "/work"));
    const container = { on: "toolchain", path: "/etc/hosts" } as const;
    const kept = file(1, "", { file: container });
    const { step, placed } = placeHotExit(s, [kept]);
    const [number] = [...placed.keys()];
    expect(number).toBe(2);
    expect(step.session.buffers.get(2)).toMatchObject({
      file: container,
      loaded: true,
    });
    expect(step.session.buffers.get(1)?.file?.on).toBe("machine");
    // Its backup says its side.
    const entry = step.session.buffers.get(2);
    if (entry === undefined) throw new Error("not placed");
    expect(hotExitBackup(entry, ["kept\n"], undefined, at(1, 1))).toMatchObject(
      { file: container },
    );
  });

  it("two kept texts of one file are both back, the same text once", () => {
    const { step, placed } = placeHotExit(oneWindow(), [
      file(3, "/work/a", { text: "one\n" }),
      file(4, "/work/a", { text: "two\n" }),
      file(5, "/work/a", { text: "one\n" }),
    ]);
    expect([...placed.values()].map((one) => one.text)).toEqual([
      "one\n",
      "two\n",
    ]);
    // A file has one buffer: the second text is a new one's, of no file.
    expect(
      [...placed.keys()].map((n) => step.session.buffers.get(n)?.file),
    ).toEqual([machineFile("/work/a"), undefined]);
    expect([...placed.values()].map((one) => one.kind)).toEqual([
      "file",
      "untitled",
    ]);
  });

  it("an empty session (its file lost) takes every kept buffer as new", () => {
    const s = oneWindow();
    const { step, placed } = placeHotExit(s, [file(7, "/work/a")]);
    expect(placed.size).toBe(1);
    const [number] = placed.keys();
    expect(step.session.buffers.get(number)?.file?.path).toBe("/work/a");
  });
});

describe("restoring a kept file", () => {
  const text = (body: string, hash: string): EditorFileReadWire => ({
    kind: "text",
    text: body,
    encoding: "utf-8",
    bom: false,
    hash,
  });

  it("the disk still at its base: the disk's text is saved, the kept one on top", () => {
    expect(restoreFile(file(1, "/work/a"), text("disk\n", "h1"))).toEqual({
      kind: "onBase",
      saved: "disk\n",
    });
  });

  it("the disk has the kept text already: it is saved, no conflict", () => {
    const kept = file(1, "/work/a", { text: "one\ntwo" });
    expect(restoreFile(kept, text("one\ntwo\n", "h2"))).toEqual({
      kind: "written",
      hash: "h2",
    });
    expect(
      restoreFile({ ...kept, bom: true }, text("one\ntwo\n", "h2")),
    ).toEqual({ kind: "conflict", diskHash: "h2" });
  });

  it("the disk changed meanwhile: W12's conflict", () => {
    expect(restoreFile(file(1, "/work/a"), text("agent\n", "h2"))).toEqual({
      kind: "conflict",
      diskHash: "h2",
    });
  });

  it("the file deleted meanwhile: E211", () => {
    expect(restoreFile(file(1, "/work/a"), { kind: "absent" })).toEqual({
      kind: "deleted",
    });
  });

  it("a new file, never written: still not on disk is its base", () => {
    const kept = file(1, "/work/a", { base: null });
    expect(restoreFile(kept, { kind: "absent" })).toEqual({
      kind: "onBase",
      saved: "",
    });
    // Someone wrote it meanwhile: a conflict.
    expect(restoreFile(kept, text("x", "h3")).kind).toBe("conflict");
  });

  it("a file that is no longer text: a conflict, the kept text kept", () => {
    expect(
      restoreFile(file(1, "/work/a"), { kind: "refused", reason: "binary" })
        .kind,
    ).toBe("conflict");
  });

  it("a file that could not be read: no conflict, as nothing says it changed", () => {
    expect(
      restoreFile(file(1, "/work/a"), {
        kind: "refused",
        reason: "接続が切れました",
        failed: true,
      }),
    ).toEqual({ kind: "unread" });
  });
});

describe("the backup kept", () => {
  it("holds the buffer, its text's chunks, base, BOM and cursor; an untitled one no path", () => {
    let s = oneWindow();
    s = must(openPath(s, { file: machineFile("a") }));
    const a = s.buffers.get(1);
    if (!a) throw new Error("no buffer 1");
    expect(
      hotExitBackup(
        a,
        ["t", "u"],
        { base: "h", encoding: "utf-16le", bom: true },
        at(2, 3),
      ),
    ).toEqual({
      number: 1,
      kind: "file",
      file: machineFile("/work/a"),
      chunks: ["t", "u"],
      base: "h",
      bom: true,
      encoding: "utf-16le",
      cursor: at(2, 3),
    });
    const u = addUntitled(s);
    const entry = u.session.buffers.get(u.buffer);
    if (!entry) throw new Error("no untitled buffer");
    expect(hotExitBackup(entry, ["u"], undefined, at(1, 1))).toEqual({
      number: u.buffer,
      kind: "untitled",
      chunks: ["u"],
      base: null,
      bom: false,
      encoding: "utf-8",
      cursor: at(1, 1),
    });
  });
});

describe("a kept record placed in another buffer", () => {
  it("is that buffer's backup, its text one chunk", () => {
    expect(
      keptBackup(
        anEditorHotExitBufferWire({
          number: 4,
          kind: "untitled",
          text: "kept",
          encoding: "utf-8",
          cursor: at(1, 2),
        }),
        7,
      ),
    ).toEqual({
      number: 7,
      kind: "untitled",
      chunks: ["kept"],
      base: null,
      bom: false,
      encoding: "utf-8",
      cursor: at(1, 2),
    });
  });
});

describe("the backup's delay", () => {
  it("is VS Code's second, a second more for every 10M characters, at most 10 s", () => {
    expect(backupDelayMs(0)).toBe(1_000);
    expect(backupDelayMs(9_999_999)).toBe(1_000);
    expect(backupDelayMs(50_000_000)).toBe(6_000);
    expect(backupDelayMs(500_000_000)).toBe(10_000);
  });
});
