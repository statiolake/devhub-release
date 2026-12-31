// @vitest-environment jsdom
/**
 * What the page keeps of the Editor (`editorPersistence.ts`) and puts back, in
 * the Editor's page driven whole. The text a kept buffer gets is
 * `hotExit.test.ts`'.
 */

import { aWindow } from "../core/tree.testKit";
import { describe, expect, it } from "vitest";
import { serializeSession } from "../session/persist";
import { SAVE_MS } from "./editorPersistence";
import {
  hashOf,
  keptBuffer,
  settled,
  TestEditor,
  textFile,
  A,
  BACKUP_MS,
  editor,
  ONE,
  passes,
  pageUnderJsdom,
} from "./controller.testKit";

pageUnderJsdom();

describe("the modified buffers", () => {
  it("are told to main as they become so and are no longer, once each", async () => {
    const e = await editor();
    e.keys("x");
    e.keys("x");
    e.keys("u");
    expect(e.take().filter((one) => one.startsWith("modified"))).toEqual([
      "modified a.txt",
    ]);
    e.keys("u");
    expect(e.take().filter((one) => one.startsWith("modified"))).toEqual([
      "modified ",
    ]);
    e.keys("<C-r>");
    expect(e.modified()).toBe(true);
    e.line("w");
    await settled();
    // Undone past what was written: modified again.
    e.take();
    e.keys("u");
    expect(e.take()).toEqual([
      'host change ["o"]',
      "windows a.txt+",
      "modified a.txt",
    ]);
  });
});

describe("the session", () => {
  it("is saved 300 ms after the first change, not after the last, and only when it changed", async () => {
    const e = await editor();
    await passes(SAVE_MS);
    e.take();
    e.keys("j");
    await passes(SAVE_MS - 100);
    e.keys("j");
    await passes(99);
    expect(e.take()).toEqual([]);
    await passes(1);
    expect(e.take()).toEqual(["session"]);
    e.keys("kj");
    await passes(SAVE_MS);
    expect(e.take()).toEqual([]);
  });

  it("is saved at once when the page goes, and not again after", async () => {
    const e = await editor();
    e.keys("j");
    e.take();
    e.flush();
    expect(e.take()).toEqual(["session"]);
    await passes(10_000);
    expect(e.take()).toEqual([]);
  });

  it("starts as it was kept", async () => {
    const before = await editor();
    before.keys("jl");
    const session = serializeSession(before.controller.session);
    const e = new TestEditor({ files: { [A]: ONE }, start: { session } });
    e.place(aWindow(1));
    await settled();
    expect(e.cursor).toEqual([2, 2]);
    // The session is main's already.
    e.take();
    await passes(10_000);
    expect(e.take()).toEqual([]);
  });
});

describe("the backups (hot exit)", () => {
  it("send a changed buffer 1 s after its last change was seen, as it is then", async () => {
    const e = await editor();
    await passes(SAVE_MS);
    e.keys("x");
    e.take();
    await passes(SAVE_MS + BACKUP_MS - 1);
    expect(e.take()).toEqual(["session"]);
    await passes(1);
    expect(e.take()).toEqual([
      'backup 1 "ne\\ntwo\\nthree" over #one|two|three|',
    ]);
    // Changed again while one waits: it waits anew.
    e.keys("x");
    await passes(SAVE_MS * 2);
    e.keys("x");
    e.take();
    await passes(SAVE_MS + BACKUP_MS - 1);
    expect(e.take()).toEqual([]);
    await passes(1);
    expect(e.take()).toEqual([
      'backup 1 "\\ntwo\\nthree" over #one|two|three|',
    ]);
  });

  it("send a change made just before with it, once", async () => {
    const e = await editor();
    e.keys("x");
    await passes(SAVE_MS + BACKUP_MS - 1);
    e.keys("x");
    e.take();
    await passes(1);
    expect(e.take()).toEqual([
      'backup 1 "e\\ntwo\\nthree" over #one|two|three|',
    ]);
    await passes(10_000);
    expect(e.take()).toEqual([]);
  });

  it("send nothing for a move of the cursor", async () => {
    const e = await editor();
    e.keys("x");
    await passes(SAVE_MS + BACKUP_MS);
    e.take();
    e.keys("j");
    await passes(10_000);
    expect(e.take()).toEqual(["session"]);
  });

  it("go at once when the page does", async () => {
    const e = await editor();
    e.keys("x");
    e.take();
    e.flush();
    expect(e.take()).toEqual([
      'backup 1 "ne\\ntwo\\nthree" over #one|two|three|',
      "session",
    ]);
    // The one that waited is not sent after it.
    await passes(10_000);
    expect(e.take()).toEqual([]);
  });

  it("are dropped once the buffer is written, or its changes are undone", async () => {
    const e = await editor();
    e.keys("x");
    e.flush();
    e.line("w");
    await settled();
    e.take();
    await passes(SAVE_MS);
    expect(e.take()).toEqual(["discard 1"]);
    e.keys("x");
    e.flush();
    e.keys("u");
    e.take();
    e.flush();
    expect(e.take()).toEqual(["discard 1"]);
    // Undone before it was sent: there is nothing to send or to drop.
    e.keys("x");
    await passes(SAVE_MS);
    e.keys("u");
    e.take();
    await passes(10_000);
    expect(e.take()).toEqual([]);
  });

  it("are of an untitled buffer too", async () => {
    const e = new TestEditor();
    e.openUnread({ on: { kind: "new" } });
    e.keys("ihey<Esc>");
    e.take();
    e.flush();
    expect(e.take()).toEqual(['backup 1 "hey" over null', "session"]);
  });

  it("are sent again when the file they are over changed", async () => {
    const e = await editor();
    e.keys("x");
    e.flush();
    e.changeOnDisk(A, undefined);
    e.take();
    e.flush();
    expect(e.take()).toEqual(['backup 1 "ne\\ntwo\\nthree" over null']);
  });

  it("put a kept buffer back on the disk's text, one undo step, and do not send it again", async () => {
    const e = new TestEditor({
      files: { [A]: ONE },
      start: {
        hotExit: [keptBuffer("ONE\ntwo\nthree", { base: hashOf(ONE) })],
      },
    });
    e.openUnread({ on: { kind: "file", path: A } });
    await settled();
    expect(e.text).toBe("ONE\ntwo\nthree");
    expect(e.modified()).toBe(true);
    e.take();
    e.flush();
    expect(e.take()).toEqual(["session"]);
    e.keys("u");
    expect(e.text).toBe("one\ntwo\nthree");
    expect(e.modified()).toBe(false);
    e.take();
    e.flush();
    expect(e.take()).toEqual(["discard 1", "session"]);
  });

  it("keep a kept buffer whose file is still being read as it was kept", async () => {
    const e = new TestEditor({
      files: { [A]: ONE },
      start: {
        hotExit: [keptBuffer("ONE\n", { number: 7, base: hashOf(ONE) })],
      },
    });
    e.reads.hold();
    e.openUnread({ on: { kind: "file", path: A } });
    await settled();
    e.take();
    e.flush();
    // It is buffer 1 here, kept as 7: sent as 1's, 7 dropped.
    expect(e.take()).toEqual([
      'backup 1 "ONE\\n" over #one|two|three|',
      "discard 7",
      "session",
    ]);
    e.reads.release();
    await settled();
    expect(e.modified()).toBe(true);
  });

  it("take a kept buffer its file has already for saved, and keep it no more", async () => {
    const e = new TestEditor({
      files: { [A]: textFile("ONE\n") },
      start: { hotExit: [keptBuffer("ONE", { base: hashOf(ONE) })] },
    });
    await e.open(A);
    expect(e.text).toBe("ONE");
    expect(e.modified()).toBe(false);
    expect(e.controller.files.conflictOf(1)).toBeUndefined();
    e.keys("x");
    e.line("w");
    await settled();
    expect(e.disk.get(`machine:${A}`)).toMatchObject({ text: "NE\n" });
  });

  it("put a kept buffer back as a conflict when its file changed meanwhile", async () => {
    const e = new TestEditor({
      files: { [A]: "other\n" },
      start: { hotExit: [keptBuffer("ONE", { base: hashOf(ONE) })] },
    });
    e.openUnread({ on: { kind: "file", path: A } });
    await settled();
    expect(e.text).toBe("ONE");
    expect(e.modified()).toBe(true);
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
  });

  it("put a kept buffer back as gone when its file is", async () => {
    const e = new TestEditor({
      start: { hotExit: [keptBuffer("ONE", { base: hashOf(ONE) })] },
    });
    e.openUnread({ on: { kind: "file", path: A } });
    await settled();
    expect(e.text).toBe("ONE");
    expect(e.asks().map((one) => one.key)).toEqual(["gone:1"]);
  });

  it("put an untitled buffer back at once, one undo step on nothing", async () => {
    const e = new TestEditor({
      start: {
        hotExit: [keptBuffer("hey", { kind: "untitled", file: undefined })],
      },
    });
    e.openUnread({ on: { kind: "buffer", bufferId: 1 } });
    expect(e.text).toBe("hey");
    expect(e.modified()).toBe(true);
    e.take();
    e.flush();
    expect(e.take()).toEqual(["session"]);
    e.keys("u");
    expect(e.text).toBe("");
    expect(e.modified()).toBe(false);
  });
});
