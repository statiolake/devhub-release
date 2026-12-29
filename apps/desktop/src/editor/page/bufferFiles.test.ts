// @vitest-environment jsdom
/**
 * The buffers' files (`bufferFiles.ts`) read, written and followed, and what
 * is said when that fails, each as the order of what the page did towards
 * the outside; in the Editor's page driven whole (`controller.testKit.ts`).
 * Which text each does to a buffer is `core/reload.test.ts`' and
 * `files.test.ts`'.
 */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { marks } from "../core/actions/marks";
import { addBuffer, deleteBuffers } from "../session/buffers";
import { bufferOf, ok } from "../session/model";
import { openPath } from "../session/open";
import {
  settled,
  TestEditor,
  textFile,
  A,
  B,
  editor,
  ONE,
  pageUnderJsdom,
} from "./controller.testKit";
import { Refusal } from "../../model/refusal";
import type { EditorFileReadWire } from "../../ipc/editorFiles";

pageUnderJsdom();

/** The file of each buffer the session has. */
const filesOf = (e: TestEditor) =>
  [...e.controller.session.buffers.values()].map((one) => one.file?.path);

describe("reading a file", () => {
  it("reads it once, follows it, and gives the hosts its text", async () => {
    const e = new TestEditor({ files: { [A]: ONE } });
    e.connectHost();
    await settled();
    e.take();
    await e.open(A);
    expect(e.take()).toEqual([
      `read ${A}`,
      "windows a.txt",
      `watch ${A}`,
      'host open "one\\ntwo\\nthree\\n"',
    ]);
    // The final line end ends the last line: it is not a line of its own.
    expect(e.text).toBe("one\ntwo\nthree");
    expect(e.modified()).toBe(false);
    expect(e.controller.texts.outsideChanges).toBe(0);
  });

  it("gives an extension the text the hosts have, whose versions and edits it is told of", async () => {
    // Written, an empty file has no line end; read, its one line is ended.
    const e = new TestEditor({ files: { [A]: "" } });
    e.connectHost();
    await settled();
    e.take();
    await e.open(A);
    expect(e.take()).toContain('host open "\\n"');
    const read = () => e.controller.extensionEditor.read(A);
    expect(read()).toMatchObject({ text: "\n", finalLineEnd: false });
    e.keys("ix<Esc>");
    expect(read()).toMatchObject({ text: "x\n", finalLineEnd: true });
  });

  it("tells an extension whether the file has its last line's end", async () => {
    const e = new TestEditor({ files: { [A]: "one\ntwo" } });
    e.connectHost();
    await settled();
    await e.open(A);
    const read = () => e.controller.extensionEditor.read(A);
    // Read with none; `:w` puts one, unless it is told not to.
    expect(read()).toMatchObject({ text: "one\ntwo\n", finalLineEnd: true });
    e.line("set editor.fix_end_of_line false");
    expect(read()).toMatchObject({ text: "one\ntwo\n", finalLineEnd: false });
  });

  it("knows nothing of a file any more once its buffer is unloaded", async () => {
    const e = new TestEditor({
      files: { [A]: { kind: "refused", reason: "バイナリファイルです" } },
    });
    await e.open(A);
    e.line("bd");
    e.write(A, ONE);
    await e.open(A);
    expect(e.text).toBe("one\ntwo\nthree");
    e.keys("x");
    expect(e.text).toBe("ne\ntwo\nthree");
    // Changed on the disk too: in conflict until it is dropped.
    e.changeOnDisk(A, "disk\n");
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
    e.line("bd!");
    await e.open(A);
    expect(e.asks()).toEqual([]);
    expect(e.text).toBe("disk");
  });

  it("says when it is read, at once for one that is", async () => {
    const e = new TestEditor({ files: { [A]: ONE } });
    e.reads.hold();
    e.openUnread({ file: { path: A } });
    const heard: string[] = [];
    void e.controller.whenRead(1).then(() => heard.push(e.text));
    await settled();
    expect(heard).toEqual([]);
    e.reads.release();
    await settled();
    expect(heard).toEqual(["one\ntwo\nthree"]);
    await e.controller.whenRead(1);
  });

  it("selects the lines a file is opened at once it is read, the cursor on the first", async () => {
    const lines = { line: 2, column: 1, end: { line: 3, column: 999 } };
    const e = new TestEditor({ files: { [A]: ONE } });
    e.reads.hold();
    e.openUnread({ file: { path: A, ...lines } });
    await settled();
    e.reads.release();
    await settled();
    const selected = () => {
      const { cursors, primary } = e.controller.current().engine.cursors;
      const { head, anchor } = cursors[primary]!;
      return [e.mode, head.lineNumber, anchor.lineNumber];
    };
    expect(selected()).toEqual(["visualLine", 2, 3]);
    e.keys("<Esc>gg");
    // A window that shows it already, and a part of a line.
    void e.controller.apply(
      openPath(e.controller.session, {
        file: machineFile(A),
        at: { lineNumber: 1, column: 2 },
        to: { lineNumber: 2, column: 2 },
      }),
    );
    expect(selected()).toEqual(["visual", 1, 2]);
  });

  it("says so too when the buffer goes before it is read", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    e.reads.hold();
    const added = addBuffer(e.controller.session, machineFile(B));
    void e.controller.apply(
      openPath(e.controller.session, { file: machineFile(B) }),
    );
    let settledNow = false;
    void e.controller.whenRead(added.buffer).then(() => {
      settledNow = true;
    });
    void e.controller.apply(
      deleteBuffers(e.controller.session, { buffers: [added.buffer] }),
    );
    await settled();
    expect(settledNow).toBe(true);
    // Its read lands on nothing.
    e.reads.release();
    await settled();
    expect(e.text).toBe("one\ntwo\nthree");
  });

  it.each(["bd!", "bw!"])(
    "goes on once `:1,9%s` deleted buffers no window had shown yet",
    async (command) => {
      const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
      // Listed and not read, as a session that came back lists them.
      for (const path of [B, "/repo/c.txt"])
        void e.controller.apply(
          ok(addBuffer(e.controller.session, machineFile(path)).session),
        );
      await settled();
      e.line(`1,9${command}`);
      await settled();
      expect(e.text).toBe("");
      expect(e.modified()).toBe(false);
      e.keys("ihey<Esc>");
      expect(e.text).toBe("hey");
      await e.open(B);
      expect(e.text).toBe("bee");
    },
  );

  it("takes a file that is not there as a new one, written over nothing", async () => {
    const e = new TestEditor();
    await e.open(A);
    e.keys("ihey<Esc>");
    e.take();
    e.line("w");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "hey\\n" over null`,
      "windows a.txt",
      "modified ",
    ]);
  });

  it("writes nothing of a file that is not there and stays empty", async () => {
    const e = new TestEditor();
    await e.open(A);
    e.take();
    e.line("w");
    expect(e.take()).toEqual([`write ${A} "" over null`]);
  });

  it("says a file it does not open, and never writes it", async () => {
    const e = new TestEditor({
      files: { [A]: { kind: "refused", reason: "バイナリファイルです" } },
    });
    await e.open(A);
    // Its window says so where the text would be, and nothing else does.
    expect(e.controller.unopened(1)).toEqual({
      summary: "a.txt を開いていません",
      detail: "バイナリファイルです",
    });
    expect(e.reported).toEqual([]);
    expect(bufferOf(e.controller.session, 1).readOnly).toBe(true);
    expect(e.log.filter((one) => one.startsWith("notices"))).toEqual([]);
    e.take();
    e.line("w!");
    await settled();
    expect(e.take()).toEqual(["report error: a.txt を保存できませんでした"]);
    expect(e.reported.at(-1)?.detail).toBe(
      "開かれていません（バイナリファイルです）",
    );
    // Nor is the nothing that stands for it written to another.
    e.line("w! b.txt");
    e.line("sav! b.txt");
    await settled();
    expect(e.take()).toEqual([
      "report error: a.txt を保存できませんでした",
      "report error: a.txt を保存できませんでした",
    ]);
  });

  it.each([
    [
      "the machine's failure",
      { kind: "refused", reason: "接続が切れました", failed: true } as const,
    ],
    ["a read that threw", undefined],
  ])(
    "says a failed read in its window until it is read: %s",
    async (_what, read) => {
      const e = new TestEditor(
        read === undefined ? {} : { files: { [A]: read } },
      );
      if (read === undefined) e.nextRead = new Refusal("接続が切れました");
      const window = await e.open(A);
      const said = e.controller.unopened(1);
      expect(said?.summary).toBe("a.txt を読み込めませんでした");
      expect(said?.detail).toContain("接続が切れました");
      expect(said?.again?.label).toBe("再試行");
      expect(e.pageNotices.get(window) ?? []).toEqual([]);
      expect(e.reported).toEqual([]);
      e.write(A, ONE);
      e.take();
      said?.again?.run();
      expect(e.controller.beingRead(1)).toBe(true);
      expect(e.controller.unopened(1)).toBeUndefined();
      await settled();
      expect(e.take()).toEqual([`read ${A} large`, `watch ${A}`]);
      expect(e.text).toBe("one\ntwo\nthree");
      expect(bufferOf(e.controller.session, 1).readOnly).toBeUndefined();
      expect(e.modified()).toBe(false);
    },
  );

  it("says a failed read as a notice once no window shows the buffer", async () => {
    const e = await editor({ files: { [A]: ONE } });
    e.write(B, { kind: "refused", reason: "接続が切れました", failed: true });
    e.line("e b.txt");
    await settled();
    const window = e.controller.session.current as number;
    expect(e.pageNotices.get(window) ?? []).toEqual([]);
    e.line("e a.txt");
    await settled();
    expect(e.pageNotices.get(window)).toMatchObject([
      { key: "read:2", summary: "b.txt を読み込めませんでした" },
    ]);
  });

  it("asks before it reads a large file: read once the person says so", async () => {
    const e = new TestEditor({
      files: { [A]: { kind: "large", bytes: 12 * 1024 * 1024 } },
    });
    e.nextAnswer = 0;
    await e.open(A);
    expect(e.take().slice(3)).toEqual([
      `read ${A}`,
      "windows a.txt",
      "ask a.txt はとても大きなファイルです（12 MB）",
      `read ${A} large`,
      `watch ${A}`,
    ]);
    expect(e.text).toBe("large");
  });

  it("asks before it reads a large file: refused when they do not", async () => {
    const e = new TestEditor({
      files: { [A]: { kind: "large", bytes: 12 * 1024 * 1024 } },
    });
    e.nextAnswer = 1;
    await e.open(A);
    expect(e.text).toBe("");
    expect(e.reported).toEqual([]);
    const said = e.controller.unopened(1);
    expect(said).toMatchObject({
      summary: "a.txt を開いていません",
      detail: "大きすぎるため（12 MB）開いていません",
      again: { label: "それでも開く" },
    });
    said?.again?.run();
    await settled();
    expect(e.text).toBe("large");
  });

  it("says the other encoding a file reads in until it is read in it", async () => {
    const e = new TestEditor({
      files: {
        [A]: textFile("あ\n", { encoding: "shift_jis", ambiguous: "euc-jp" }),
      },
    });
    e.connectHost();
    await settled();
    await e.open(A);
    expect(e.asks().map((one) => one.key)).toEqual(["encoding:1"]);
    e.take();
    e.write(A, textFile("い\n", { encoding: "euc-jp" }));
    e.press("EUC-JP で開き直す");
    await settled();
    expect(e.take().filter((one) => !one.startsWith("host "))).toEqual([
      `read ${A} large as euc-jp`,
    ]);
    expect(e.asks()).toEqual([]);
    expect(e.text).toBe("い");
    expect(e.modified()).toBe(false);
  });

  it("says the other encoding of what the file is now, once it changed on the disk", async () => {
    const e = new TestEditor({
      files: {
        [A]: textFile("あ\n", { encoding: "shift_jis", ambiguous: "euc-jp" }),
      },
    });
    await e.open(A);
    e.changeOnDisk(A, textFile("い\n"));
    expect(e.asks()).toEqual([]);
    e.changeOnDisk(
      A,
      textFile("う\n", { encoding: "shift_jis", ambiguous: "euc-jp" }),
    );
    expect(e.asks().map((one) => one.key)).toEqual(["encoding:1"]);
  });

  it("puts the other encoding's notice away when the person does", async () => {
    const e = new TestEditor({
      files: {
        [A]: textFile("あ\n", { encoding: "shift_jis", ambiguous: "euc-jp" }),
      },
    });
    await e.open(A);
    e.asks()[0]?.close?.();
    expect(e.asks()).toEqual([]);
    // For good: there is nothing left to bring back.
    expect(e.controller.files.mark(1)).toBeUndefined();
  });

  it("reads a container file through the toolchain, and names its container", async () => {
    const e = await editor();
    e.disk.set("toolchain:/usr/lib/x.txt", textFile("x\n"));
    void e.controller.apply(
      openPath(e.controller.session, {
        file: { on: "toolchain", path: "/usr/lib/x.txt" },
      }),
    );
    await settled();
    expect(e.take().filter((one) => /^(?:read|watch)/u.test(one))).toEqual([
      "read toolchain:/usr/lib/x.txt",
      `watch ${A},toolchain:/usr/lib/x.txt`,
    ]);
    expect(e.controller.chrome.now().windows[0]?.status.name).toBe(
      "api:/usr/lib/x.txt",
    );
  });

  it("`:e!` puts the disk's text as one undo step on the buffer's", async () => {
    const e = await editor();
    e.keys("x");
    e.take();
    e.line("e!");
    await settled();
    expect(e.take()).toEqual([
      `read ${A} large`,
      'host change ["one\\n"]',
      "windows a.txt",
      "modified ",
    ]);
    expect(e.text).toBe("one\ntwo\nthree");
    e.keys("u");
    expect(e.text).toBe("ne\ntwo\nthree");
    expect(e.modified()).toBe(true);
  });

  it("`:e!` of a file gone from the disk keeps the buffer, modified", async () => {
    const e = await editor();
    e.disk.clear();
    e.line("e!");
    await settled();
    expect(e.text).toBe("one\ntwo\nthree");
    expect(e.modified()).toBe(true);
    expect(e.asks().map((one) => one.key)).toEqual(["gone:1"]);
  });

  it("`:r` puts a file's lines below the cursor's, one undo step", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n  sea\n" } });
    e.line("r b.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${B} large`,
      'host change ["bee\\n  sea\\n"]',
      "windows a.txt+",
      "modified a.txt",
    ]);
    expect(e.text).toBe("one\nbee\n  sea\ntwo\nthree");
    expect(e.cursor).toEqual([2, 1]);
    e.keys("u");
    expect(e.text).toBe("one\ntwo\nthree");
    expect(e.modified()).toBe(false);
  });

  it("`:r` of a file that is not there says so", async () => {
    const e = await editor();
    e.line("r nosuch");
    await settled();
    expect(e.take()).toEqual([
      "read /w/nosuch large",
      "report info: nosuch はありません。",
    ]);
  });

  it("an edit on the line an Enter just made leaves its indent under the cursor", async () => {
    const e = await editor({ files: { [A]: "  one\n" } });
    e.keys("A<CR>");
    const at = { startLineNumber: 2, startColumn: 1 };
    const range = { ...at, endLineNumber: 2, endColumn: 1 };
    const refused = await e.controller.applyWorkspaceEdit([
      {
        file: { on: "machine", path: A },
        version: e.controller.modelOf(1)?.getVersionId(),
        edits: [{ range, text: "two\n" }],
      },
    ]);
    expect(refused).toBeUndefined();
    expect(e.text).toBe("  one\ntwo\n  ");
    expect(e.cursor).toEqual([3, 3]);
  });

  it("reads a file an edit names before it makes it, as a hidden buffer", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    const range = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 4,
    };
    const done = e.controller.applyWorkspaceEdit([
      { file: { on: "machine", path: B }, edits: [{ range, text: "sea" }] },
    ]);
    await settled();
    expect(await done).toBeUndefined();
    expect(e.controller.modelOf(2)?.getValue()).toBe("sea");
    expect(e.modified(2)).toBe(true);
    // One that cannot be read refuses the edit, saying why.
    e.write("/w/c.txt", { kind: "refused", reason: "バイナリファイルです" });
    const refused = e.controller.applyWorkspaceEdit([
      {
        file: { on: "machine", path: "/w/c.txt" },
        edits: [{ range, text: "sea" }],
      },
    ]);
    await settled();
    expect(await refused).toContain("バイナリファイルです");
  });
});

describe("a read that does not come back", () => {
  it.each(["e!", `r ${B}`, `w >> ${B}`])(
    ":%s says why, and the text stays",
    async (line) => {
      const e = new TestEditor({ files: { [A]: ONE, [B]: ONE } });
      await e.open(A);
      e.keys("x");
      e.nextRead = new Refusal("接続が切れました");
      e.line(line);
      await settled();
      expect(JSON.stringify([e.reported, e.asks()])).toContain(
        "接続が切れました",
      );
      expect(e.text).toBe("ne\ntwo\nthree");
    },
  );
});

describe("writing a file", () => {
  it("writes every modified buffer, those no window shows too, when none are named", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    const first = { startLineNumber: 1, startColumn: 1 };
    const edit = e.controller.applyWorkspaceEdit([
      {
        file: { on: "machine", path: B },
        edits: [
          { range: { ...first, endLineNumber: 1, endColumn: 4 }, text: "sea" },
        ],
      },
    ]);
    await settled();
    await edit;
    e.keys("x");
    const saved = e.controller.saveFor(undefined);
    await settled();
    expect(await saved).toBeUndefined();
    expect([e.modified(), e.modified(2)]).toEqual([false, false]);
    // One with no file is named: nothing took its text.
    e.line("enew");
    e.keys("ia<Esc>");
    const left = e.controller.saveFor(undefined);
    await settled();
    expect(await left).toBe("[無名]");
  });

  it("sends the text over the hash it was read at; saved once it has landed", async () => {
    const e = await editor();
    e.keys("x");
    expect(e.take()).toEqual([
      'host change [""]',
      "windows a.txt+",
      "modified a.txt",
    ]);
    e.line("w");
    expect(e.take()).toEqual([
      `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three|`,
    ]);
    expect(e.modified()).toBe(true);
    await settled();
    expect(e.take()).toEqual(["host save", "windows a.txt", "modified "]);
    expect(e.modified()).toBe(false);
    // The next is over what was written.
    e.keys("x");
    e.take();
    e.line("w");
    expect(e.take()).toEqual([
      `write ${A} "e\\ntwo\\nthree\\n" over #ne|two|three|`,
    ]);
  });

  it("writes it in the encoding and with the mark it was read in", async () => {
    const e = await editor({
      files: { [A]: textFile("one", { encoding: "utf-16le", bom: true }) },
    });
    e.line("w");
    await settled();
    // The last line is ended (`editor.fix_end_of_line`).
    expect(e.take()).toEqual([
      `write ${A} "one\\n" over #one as utf-16le bom`,
      "host save",
    ]);
  });

  it("another encoding set is a change until it is written in it", async () => {
    const e = await editor();
    e.line("set editor.encoding shift_jis");
    expect(e.modified()).toBe(true);
    expect(e.take().slice(1)).toEqual(["windows a.txt+", "modified a.txt"]);
    e.line("w");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "one\\ntwo\\nthree\\n" over #one|two|three| as shift_jis`,
      "host save",
      "windows a.txt",
      "modified ",
    ]);
  });

  it("text typed while a write is under way is not saved by it", async () => {
    const e = await editor();
    e.keys("x");
    e.writes.hold();
    e.line("w");
    e.keys("x");
    e.take();
    e.writes.release();
    await settled();
    expect(e.take()).toEqual(["host save"]);
    expect(e.modified()).toBe(true);
    e.keys("u");
    expect(e.modified()).toBe(false);
  });

  it("a write while another is under way goes after it, over what it left, as the text was then", async () => {
    const e = await editor();
    e.writes.hold();
    e.keys("x");
    e.line("w");
    e.keys("x");
    e.line("w");
    e.keys("x");
    // The last of those that wait is the one written.
    e.line("w");
    e.keys("x");
    expect(e.take().filter((one) => one.startsWith("write"))).toEqual([
      `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three|`,
    ]);
    e.writes.release();
    await settled();
    const after = e.take();
    expect(after.filter((one) => one.startsWith("write"))).toEqual([
      `write ${A} "\\ntwo\\nthree\\n" over #ne|two|three|`,
    ]);
    expect(after.filter((one) => one.startsWith("report"))).toEqual([]);
    expect(e.disk.get(`machine:${A}`)).toMatchObject({
      text: "\ntwo\nthree\n",
    });
  });

  it("a write that waited goes to the file the buffer has by then", async () => {
    const e = await editor();
    e.writes.hold();
    e.keys("x");
    e.line("w");
    e.keys("x");
    e.line("w");
    e.disk.set(`machine:${B}`, textFile("ne\ntwo\nthree\n"));
    e.controller.moved(A, B);
    e.writes.release();
    await settled();
    expect(e.disk.get(`machine:${B}`)).toMatchObject({
      text: "e\ntwo\nthree\n",
    });
    expect(e.disk.get(`machine:${A}`)).toMatchObject({
      text: "ne\ntwo\nthree\n",
    });
  });

  it("a write that waited goes to the file it was asked of, not to the one `:sav` made since", async () => {
    const e = await editor();
    e.writes.hold();
    e.keys("x");
    e.line("w");
    e.keys("x");
    e.line("w");
    const release = e.writes.passLater();
    e.keys("x");
    e.line("sav b.txt");
    await settled();
    release();
    await settled();
    expect(e.disk.get(`machine:${A}`)).toMatchObject({
      text: "e\ntwo\nthree\n",
    });
    expect(e.disk.get(`machine:${B}`)).toMatchObject({
      text: "\ntwo\nthree\n",
    });
    expect(e.modified()).toBe(false);
  });

  it("a quit waits for a write that waits for another", async () => {
    const e = await editor();
    e.writes.hold();
    e.keys("x");
    e.line("w");
    e.keys("x");
    e.line("w");
    e.line("q");
    e.writes.release();
    await settled();
    expect(e.disk.get(`machine:${A}`)).toMatchObject({
      text: "e\ntwo\nthree\n",
    });
  });

  it("a quit's `!` does not drop what was typed while its write was under way", async () => {
    for (const line of ["wq!", "wqa!"]) {
      const e = await editor();
      e.writes.hold();
      e.keys("x");
      e.line(line);
      e.keys("x");
      e.writes.release();
      await settled();
      expect(e.take().filter((one) => one.startsWith("pane"))).toEqual([]);
      expect(e.modified()).toBe(true);
      expect(e.text).toBe("e\ntwo\nthree");
      // Asked as at any close, its answers the command given again.
      const [asked] = e.asks();
      expect(asked?.key).toBe("unsaved:1");
      asked?.actions?.[1]?.run();
      await settled();
      expect(e.take().filter((one) => one.startsWith("pane"))).toEqual([
        line === "wq!"
          ? "pane close editor:1 --top --force"
          : "pane close editor:1 --scope kind --top --force",
      ]);
    }
  });

  it.each([
    "w | bd!",
    "w | bw!",
    "w | bd",
    "w | e!",
    "w b.txt | q!",
    "wq! b.txt",
  ])("`:%s` lets go of nothing when its write failed", async (line) => {
    const e = await editor();
    e.keys("x");
    e.nextWrite = { kind: "failed", reason: "空き容量がありません" };
    e.line(line);
    await settled();
    expect(e.text).toBe("ne\ntwo\nthree");
    expect(e.modified()).toBe(true);
    expect(e.take().filter((one) => one.startsWith("pane"))).toEqual([]);
  });

  it("`:w | bd` goes once the write has landed, and asks about what was typed meanwhile", async () => {
    const e = await editor();
    e.keys("x");
    e.line("w | bd");
    await settled();
    expect(filesOf(e)).toContain(A);
    expect(bufferOf(e.controller.session, 1).loaded).toBe(false);
    const typed = await editor();
    typed.writes.hold();
    typed.keys("x");
    typed.line("w | bd");
    typed.keys("x");
    typed.writes.release();
    await settled();
    expect(typed.text).toBe("e\ntwo\nthree");
    expect(typed.asks()[0]?.key).toBe("unsaved:1");
  });

  it("a write in another encoding than the one set since does not save the buffer", async () => {
    const e = await editor();
    e.writes.hold();
    e.keys("x");
    e.line("w");
    e.line("set editor.encoding shift_jis");
    e.writes.release();
    await settled();
    expect(e.modified()).toBe(true);
  });

  it("does not write over a file changed meanwhile; `!` does", async () => {
    const e = await editor();
    e.keys("x");
    e.write(A, "other\n");
    e.take();
    e.line("w");
    await settled();
    // Said where the person typed it, over the choice; no page notice.
    expect(e.take().slice(1)).toEqual([]);
    expect(e.asks()).toHaveLength(1);
    expect(e.modified()).toBe(true);
    e.line("w!");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three| force`,
      "host save",
      "windows a.txt",
      "modified ",
    ]);
    expect(e.disk.get(`machine:${A}`)).toMatchObject({
      text: "ne\ntwo\nthree\n",
    });
  });

  it.each([
    [
      "the disk's refusal",
      { kind: "failed", reason: "空き容量がありません" } as const,
    ],
    ["a write that threw", new Refusal("空き容量がありません")],
  ])(
    "holds a failed write over its text until it is written: %s",
    async (_what, answer) => {
      const e = await editor();
      e.keys("x");
      e.take();
      e.nextWrite = answer;
      e.line("w");
      await settled();
      expect(e.take().slice(1)).toEqual([]);
      expect(e.asks()[0]?.key).toBe("write:1");
      expect(e.asks()[0]?.summary).toBe("a.txt を保存できませんでした");
      expect(e.asks()[0]?.detail).toContain("空き容量がありません");
      expect(e.modified()).toBe(true);
      e.press("再試行");
      await settled();
      expect(e.take()).toEqual([
        `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three|`,
        "host save",
        "windows a.txt",
        "modified ",
      ]);
    },
  );

  it("a quit after a write waits for it to land", async () => {
    const e = await editor();
    e.keys("x");
    e.writes.hold();
    e.take();
    e.line("wq");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three|`,
    ]);
    e.writes.release();
    await settled();
    expect(e.take()).toEqual([
      "host save",
      "windows a.txt",
      "modified ",
      "pane close editor:1 --top",
    ]);
  });

  it("a quit waits for a write typed before it, still under way", async () => {
    const e = await editor();
    e.keys("x");
    e.writes.hold();
    e.line("w");
    e.take();
    e.line("q");
    await settled();
    expect(e.take()).toEqual([]);
    e.writes.release();
    await settled();
    expect(e.take().at(-1)).toBe("pane close editor:1 --top");
  });

  it("nothing quits after a write that failed", async () => {
    const e = await editor();
    e.keys("x");
    e.nextWrite = { kind: "failed", reason: "空き容量がありません" };
    e.take();
    e.line("wq");
    await settled();
    expect(e.take().slice(1)).toEqual([]);
    expect(e.asks()[0]?.key).toBe("write:1");
  });

  it("`:w {file}` writes a new file and leaves the buffer as it is", async () => {
    const e = await editor();
    e.keys("x");
    e.take();
    e.line("w b.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${B}`,
      `write ${B} "ne\\ntwo\\nthree\\n" over null`,
    ]);
    expect(e.modified()).toBe(true);
  });

  it("`:w {file}` onto one that is there asks first", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    e.line("w b.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${B}`,
      "report info: b.txt は既にあります。",
    ]);
    e.press("上書き");
    await settled();
    expect(e.take()).toEqual([
      `read ${B}`,
      `write ${B} "one\\ntwo\\nthree\\n" over #bee| force`,
    ]);
  });

  it("上書き does not write over a file opened since, nor make a second buffer of it", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    e.line("sav b.txt");
    await settled();
    await e.open(B);
    e.take();
    e.press("上書き");
    await settled();
    expect(e.take()).toEqual([
      `read ${B}`,
      "report error: b.txt を保存できませんでした",
    ]);
    expect(e.reported.at(-1)?.detail).toMatch(/^このファイルは別のバッファで/u);
  });

  it("nor does `:sav` make one of a file opened while it was written", async () => {
    const e = await editor({ files: { [A]: ONE } });
    e.writes.hold();
    e.line("sav b.txt");
    await settled();
    await e.open(B);
    e.writes.release();
    await settled();
    expect(filesOf(e)).toEqual([A, B]);
    expect(e.reported.at(-1)?.summary).toMatch(/^b\.txt に書き込みましたが/u);
  });

  it("a file moved onto the path of a buffer with nothing unsaved takes its place and its windows", async () => {
    const e = await editor({ files: { [A]: ONE } });
    e.keys("x");
    await e.open(B);
    e.controller.moved(A, B);
    await settled();
    expect(filesOf(e)).toEqual([B]);
    expect(e.modified()).toBe(true);
    expect(e.controller.windows.current?.engine.buffer.getLineContent(1)).toBe(
      "ne",
    );
  });

  it("one with unsaved text stays its file's, whatever moved there", async () => {
    const e = await editor({ files: { [A]: ONE } });
    await e.open(B);
    e.keys("ix<Esc>");
    expect(e.controller.unsavedAt(B)).toMatch(/^b\.txt には/u);
    e.controller.moved(A, B);
    expect(filesOf(e)).toEqual([A, B]);
  });

  it("`:[range]w >> {file}` adds the lines to it", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    e.line("2w >> b.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${B} large`,
      `write ${B} "bee\\ntwo\\n" over #bee|`,
    ]);
  });

  it.each(["2w >> b.txt", "2w! >> b.txt"])(
    "`:%s`: reads the file however large it is, and adds the lines to it",
    async (line) => {
      const e = await editor({
        files: { [A]: ONE, [B]: { kind: "large", bytes: 12 * 1024 * 1024 } },
      });
      e.line(line);
      await settled();
      expect(e.take()).toEqual([
        `read ${B} large`,
        `write ${B} "large\\ntwo\\n" over #large|`,
      ]);
    },
  );

  it("`:w! >> {file}` writes over nothing but what it read", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    e.writes.hold();
    e.line("2w! >> b.txt");
    await settled();
    e.write(B, "bee\nmore\n");
    e.writes.release();
    await settled();
    expect(e.take()).toEqual([
      `read ${B} large`,
      `write ${B} "bee\\ntwo\\n" over #bee|`,
      "report error: b.txt を保存しませんでした: ディスク上で変更されています",
    ]);
  });

  it("`:w {file}` onto a large one that is there asks first too", async () => {
    const e = await editor({
      files: { [A]: ONE, [B]: { kind: "large", bytes: 12 * 1024 * 1024 } },
    });
    e.line("w b.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${B}`,
      "report info: b.txt は既にあります。",
    ]);
  });

  it("names `:w!` where a file's version cannot be told, but not for an append", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    const failed = {
      kind: "failed",
      reason: "調べられません",
      unversioned: true,
    } as const;
    e.nextWrite = failed;
    e.line("2w! >> b.txt");
    await settled();
    expect(e.reported.at(-1)?.detail).toBe("調べられません");
    e.nextWrite = failed;
    e.line("w");
    await settled();
    expect(e.asks()[0]?.detail).toContain(":w!");
  });

  it("`:sav` makes the buffer that file, saved", async () => {
    const e = await editor();
    e.keys("x");
    e.take();
    e.line("sav b.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${B}`,
      `write ${B} "ne\\ntwo\\nthree\\n" over null`,
      `watch ${B}`,
      "modified ",
      "windows b.txt",
      "host close",
      'host open "ne\\ntwo\\nthree\\n"',
    ]);
    expect(e.modified()).toBe(false);
    e.line("w");
    expect(e.take()).toEqual([
      `write ${B} "ne\\ntwo\\nthree\\n" over #ne|two|three|`,
    ]);
  });
});

describe("two paths of one file (a link, another case)", () => {
  const LINK = "/w/link.txt";
  const linked = async (more: Record<string, EditorFileReadWire> = {}) => {
    const e = await editor({
      files: { [A]: ONE, [LINK]: textFile(ONE, { real: A }), ...more },
    });
    return e;
  };

  it("give one buffer, as in Neovim: the file's text stays as it was", async () => {
    const e = await linked();
    e.keys("x");
    await e.open(LINK);
    await settled();
    expect(filesOf(e)).toEqual([A]);
    expect(e.modified()).toBe(true);
    expect(e.controller.windows.current?.engine.buffer.getLineContent(1)).toBe(
      "ne",
    );
    // The path means the buffer now: nothing is read again.
    e.take();
    await e.open(LINK);
    expect(e.take().filter((line) => line.startsWith("read"))).toEqual([]);
    expect(filesOf(e)).toEqual([A]);
  });

  it("the link opened first keeps its buffer", async () => {
    const e = await linked();
    e.line("enew");
    e.line("bw a.txt");
    await e.open(LINK);
    await e.open(A);
    await settled();
    expect(filesOf(e).filter((path) => path !== undefined)).toEqual([LINK]);
  });

  it("a buffer saved as another file is not the link's any more", async () => {
    const e = new TestEditor({
      files: { [LINK]: textFile(ONE, { real: A }), [A]: ONE },
    });
    await e.open(LINK);
    e.keys("x");
    e.line(`sav ${B}`);
    await settled();
    await e.open(LINK);
    await settled();
    expect(filesOf(e)).toEqual([B, LINK]);
    expect(e.text).toBe("one\ntwo\nthree");
  });

  it("two links of one file are one buffer too", async () => {
    const e = await linked({ [B]: textFile(ONE, { real: "/w/c.txt" }) });
    e.disk.set("machine:/w/d.txt", textFile(ONE, { real: "/w/c.txt" }));
    await e.open(B);
    await settled();
    await e.open("/w/d.txt");
    await settled();
    expect(filesOf(e)).toEqual([A, B]);
  });

  it("a place asked for in the link is gone to", async () => {
    const e = await linked();
    e.openUnread({ file: { path: LINK, line: 3, column: 2 } });
    await settled();
    expect(filesOf(e)).toEqual([A]);
    expect(e.cursor).toEqual([3, 2]);
  });

  it("`:sav` onto a link of another buffer's file is refused", async () => {
    const e = await linked();
    await e.open(B);
    e.take();
    e.line("sav! link.txt");
    await settled();
    expect(e.take()).toEqual([
      `read ${LINK}`,
      "report error: link.txt を保存できませんでした",
    ]);
  });
});

describe("a file changed on the disk", () => {
  it("reloads an unmodified buffer: its marks and the hosts hear the text, then the cursors go", async () => {
    const e = await editor();
    e.keys("jmajl");
    expect(e.cursor).toEqual([3, 2]);
    const seen: unknown[] = [];
    e.onHostMessage = () => {
      const m = e.controller.current();
      seen.push({
        text: e.text,
        mark: m.services.state.get(marks, m.buffer).get("a"),
        cursor: m.engine.cursors.cursors[0]?.head,
      });
    };
    e.take();
    e.changeOnDisk(A, "zero\none\ntwo\nthree\n");
    expect(e.take()).toEqual(['host change ["zero\\n"]']);
    expect(seen).toEqual([
      {
        text: "zero\none\ntwo\nthree",
        mark: { lineNumber: 3, column: 1 },
        cursor: { lineNumber: 3, column: 2 },
      },
    ]);
    expect(e.cursor).toEqual([4, 2]);
    e.keys("gg'a");
    expect(e.cursor).toEqual([3, 1]);
    expect(e.modified()).toBe(false);
    e.keys("u");
    expect(e.text).toBe("one\ntwo\nthree");
    expect(e.modified()).toBe(true);
  });

  it("a write after the reload is over the disk's text", async () => {
    const e = await editor();
    e.changeOnDisk(A, "zero\n");
    e.take();
    e.line("w");
    expect(e.take()).toEqual([`write ${A} "zero\\n" over #zero|`]);
  });

  it("holds a conflict with a modified buffer; 再読み込み takes the disk's", async () => {
    const e = await editor();
    e.keys("x");
    e.take();
    e.changeOnDisk(A, "other\n");
    // Where the file is, and nowhere else.
    expect(e.take()).toEqual([]);
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
    expect(e.text).toBe("ne\ntwo\nthree");
    e.press("再読み込み");
    await settled();
    expect(e.take()).toEqual([
      `read ${A} large`,
      'host change ["other"]',
      "windows a.txt",
      "modified ",
    ]);
    expect(e.text).toBe("other");
  });

  it("holds a conflict with a modified buffer; 上書き保存 writes over the disk's", async () => {
    const e = await editor();
    e.keys("x");
    e.changeOnDisk(A, "other\n");
    e.take();
    e.press("上書き保存");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "ne\\ntwo\\nthree\\n" over #one|two|three| force`,
      "host save",
      "windows a.txt",
      "modified ",
    ]);
  });

  it("compares a conflict with the disk beside the Editor's text, as both are now, until it is over", async () => {
    const e = await editor();
    const { diskDiff } = e.controller;
    const sides = () => {
      const [, view] =
        diskDiff.over({ window: 1, buffer: 1 })?.state.regions ?? [];
      return view?.type === "diffView" ? [view.old, view.new] : undefined;
    };
    const press = (label: string) => {
      const [strip] =
        diskDiff.over({ window: 1, buffer: 1 })?.state.regions ?? [];
      if (strip?.type !== "toolbar") throw new Error("no toolbar");
      diskDiff.over({ window: 1, buffer: 1 })?.pressStrip(
        "#0",
        strip.items
          .filter((one) => one.kind !== "text")
          .findIndex((one) => one.label === label),
      );
    };
    e.keys("x");
    e.changeOnDisk(A, "other\n");
    e.take();
    e.press("差分を見る");
    await settled();
    expect(e.take()).toEqual([`read ${A} large as utf-8`]);
    expect(sides()).toEqual([{ text: "other" }, { text: "ne\ntwo\nthree" }]);
    // Nothing is taken or written by looking.
    expect(e.modified()).toBe(true);
    // Both sides are what they are now.
    e.changeOnDisk(A, "once more\n");
    await settled();
    e.keys("x");
    expect(sides()).toEqual([{ text: "once more" }, { text: "e\ntwo\nthree" }]);
    press("閉じる");
    expect(sides()).toBeUndefined();
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
    e.press("差分を見る");
    await settled();
    press("上書き保存");
    await settled();
    expect(sides()).toBeUndefined();
    expect(e.asks()).toEqual([]);
    expect(e.take()).toContain(
      `write ${A} "e\\ntwo\\nthree\\n" over #one|two|three| force`,
    );
  });

  it("the conflict is over when the disk is back to what was read", async () => {
    const e = await editor();
    e.keys("x");
    e.changeOnDisk(A, "other\n");
    e.take();
    e.changeOnDisk(A, ONE);
    expect(e.asks()).toEqual([]);
    expect(e.modified()).toBe(true);
  });

  it("the conflict is over when the disk's text takes the place of a buffer undone to unmodified", async () => {
    const e = await editor();
    e.keys("x");
    e.changeOnDisk(A, "other\n");
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
    e.keys("u");
    e.changeOnDisk(A, "another\n");
    expect(e.asks()).toEqual([]);
    expect(e.modified()).toBe(false);
  });

  it("keeps a buffer whose file was deleted, modified until 保存 writes it back", async () => {
    const e = await editor();
    e.changeOnDisk(A, undefined);
    expect(e.take()).toEqual(["windows a.txt+", "modified a.txt"]);
    expect(e.asks().map((one) => one.key)).toEqual(["gone:1"]);
    e.press("保存");
    await settled();
    expect(e.take()).toEqual([
      `write ${A} "one\\ntwo\\nthree\\n" over null`,
      "host save",
      "windows a.txt",
      "modified ",
    ]);
  });

  it("a choice stays until it is made: put aside, its mark brings it back", async () => {
    const e = await editor();
    e.keys("x");
    e.changeOnDisk(A, "other\n");
    expect(e.controller.files.mark(1)?.text).toBe("競合");
    e.asks()[0]?.close?.();
    expect(e.asks()).toEqual([]);
    e.controller.files.mark(1)?.press();
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
    e.press("上書き保存");
    await settled();
    expect(e.asks()).toEqual([]);
    expect(e.controller.files.mark(1)).toBeUndefined();
  });

  it("a refused `:w` brings the choice up, and says at the cursor how to answer", async () => {
    const e = await editor();
    e.keys("x");
    // Main has not told of the change yet.
    e.write(A, "other\n");
    e.line("w");
    await settled();
    expect(e.asks().map((one) => one.key)).toEqual(["conflict:1"]);
    expect(e.reported).toEqual([]);
    const float = e.controller.chrome.now().float?.parts;
    expect(JSON.stringify(float)).toContain(":w!");
    // Put aside, the next refusal brings it up again.
    e.asks()[0]?.close?.();
    e.line("w");
    await settled();
    expect(e.asks()).toHaveLength(1);
  });

  it("says what began where nobody looks as a page notice too, once", async () => {
    const e = await editor({ files: { [A]: ONE, [B]: "bee\n" } });
    e.keys("x");
    e.line("e! b.txt");
    await settled();
    e.keys("x");
    e.line("e! a.txt");
    await settled();
    e.keys("x");
    // `b.txt` is in no window.
    e.changeOnDisk(B, "other\n");
    expect(e.pageNotices.get(1)?.map((one) => one.key)).toEqual(["conflict:2"]);
    // `a.txt` is on screen: over its text, never a notice.
    e.changeOnDisk(A, "other\n");
    expect(e.pageNotices.get(1)?.map((one) => one.key)).toEqual(["conflict:2"]);
    expect(e.asks(1)).toHaveLength(1);
    // One seen where it is does not become a notice when its window leaves it.
    e.line("e! b.txt");
    await settled();
    expect(e.pageNotices.get(1)?.map((one) => one.key)).toEqual(["conflict:2"]);
    expect(e.asks(2)).toHaveLength(1);
    // The page going takes them with it.
    e.controller.files.endFileNotices();
    expect(e.pageNotices.get(1)).toEqual([]);
  });
});
