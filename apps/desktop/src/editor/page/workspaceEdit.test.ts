/** The edit applier over a fake controller: buffers as `StringBuffer`s, files as a map. */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import type { EditorListingWire } from "../../ipc/editorFiles";
import { Refusal } from "../../model/refusal";
import type { WorkspaceEdit } from "../../model/languageRequests";
import { StringBuffer } from "../core/stringBuffer";
import type { Range, TextEdit } from "../core/types";
import { addBuffer, movedBuffers } from "../session/buffers";
import {
  bufferOf,
  emptySession,
  withBuffer,
  type BufferEntry,
  type BufferNumber,
  type Session,
} from "../session/model";
import { EditApplier, type EditTarget } from "./workspaceEdit";

const at = (line: number, from: number, to = from): Range => ({
  startLineNumber: line,
  startColumn: from,
  endLineNumber: line,
  endColumn: to,
});
const machine = (path: string) => ({ on: "machine" as const, path });

/** A fake page: `disk` the Workspace's files, `open` the loaded buffers' texts. */
function page(disk: Record<string, string>, loaded: readonly string[] = []) {
  let session = emptySession("/w").session;
  const buffers = new Map<BufferNumber, StringBuffer>();
  const versions = new Map<BufferNumber, number>();
  const files = new Map(Object.entries(disk));
  const log: string[] = [];
  const load = (path: string): BufferNumber => {
    const added = addBuffer(session, machineFile(path));
    session = withBuffer(added.session, {
      ...bufferOf(added.session, added.buffer),
      loaded: true,
    });
    if (!buffers.has(added.buffer)) {
      const text = files.get(path);
      buffers.set(added.buffer, new StringBuffer(text ?? ""));
    }
    return added.buffer;
  };
  for (const path of loaded) {
    const n = load(path);
    versions.set(n, 1);
  }
  const listing = (dir: string): EditorListingWire => {
    const names = new Map<string, boolean>();
    for (const path of files.keys()) {
      if (!path.startsWith(`${dir}/`)) continue;
      const [name, ...rest] = path.slice(dir.length + 1).split("/");
      names.set(name, rest.length > 0 || (names.get(name) ?? false));
    }
    return {
      kind: "entries",
      entries: [...names].map(([name, directory]) => ({ name, directory })),
    };
  };
  const target: EditTarget = {
    get session(): Session {
      return session;
    },
    text: (buffer) => {
      const lines = buffers.get(buffer);
      return lines && { lines };
    },
    load: (path) => {
      log.push(`load ${path}`);
      if (path.endsWith(".bin"))
        return Promise.reject(new Refusal("not UTF-8"));
      return Promise.resolve(load(path));
    },
    edit: (buffer, batches) => {
      const lines = buffers.get(buffer) as StringBuffer;
      const origin = { lineNumber: 1, column: 1 };
      const places = {
        cursors: [{ head: origin, anchor: origin }],
        primary: 0,
      };
      lines.pushStackElement();
      for (const edits of batches)
        lines.pushEditOperations(places, edits, () => places);
      lines.pushStackElement();
      versions.set(buffer, (versions.get(buffer) ?? 0) + 1);
      log.push(`edit ${String(buffer)}`);
    },
    version: (buffer) => versions.get(buffer),
    list: (path) => Promise.resolve(listing(path)),
    create: (path) => {
      log.push(`create ${path}`);
      if (files.has(path))
        return Promise.resolve({ kind: "failed", reason: "it is there" });
      files.set(path, "");
      return Promise.resolve({ kind: "done" });
    },
    rename: (from, to) => {
      log.push(`rename ${from} ${to}`);
      const text = files.get(from);
      if (text === undefined)
        return Promise.resolve({ kind: "failed", reason: "no file" });
      files.delete(from);
      files.set(to, text);
      return Promise.resolve({ kind: "done" });
    },
    remove: (path) => {
      log.push(`remove ${path}`);
      for (const one of [...files.keys()])
        if (one === path || one.startsWith(`${path}/`)) files.delete(one);
      return Promise.resolve({ kind: "done" });
    },
    moved: (from, to) => {
      session = movedBuffers(session, from, to).session;
    },
  };
  const textOf = (path: string): string | undefined => {
    for (const [n, b] of buffers)
      if (bufferOf(session, n).file?.path === path) return b.getValue();
    return undefined;
  };
  const bufferAt = (path: string): BufferNumber | undefined => {
    for (const n of buffers.keys())
      if (bufferOf(session, n).file?.path === path) return n;
    return undefined;
  };
  const setModified = (n: BufferNumber) => {
    session = withBuffer(session, {
      ...bufferOf(session, n),
      text: { empty: false, modified: true } as BufferEntry["text"],
    });
  };
  return {
    applier: new EditApplier(target),
    target,
    files,
    log,
    textOf,
    bufferAt,
    /** `path`'s buffer has unsaved text. */
    modify: (path: string) => {
      setModified(bufferAt(path) as BufferNumber);
    },
    /** The person types `text` at the start of `path`'s buffer. */
    typed: (path: string, text: string) => {
      const n = bufferAt(path) as BufferNumber;
      target.edit(n, [[edit(at(1, 1), text)]]);
      setModified(n);
    },
    buffers,
    versions,
  };
}

const edit = (range: Range, text: string): TextEdit => ({ range, text });

describe("the edit applier", () => {
  it("edits a loaded buffer as one undo step, and a file not loaded as a hidden buffer left modified", async () => {
    const p = page({ "/w/a.ts": "let a = 1;", "/w/b.ts": "a();\na();" }, [
      "/w/a.ts",
    ]);
    const failure = await p.applier.apply([
      {
        file: machine("/w/a.ts"),
        version: 1,
        edits: [edit(at(1, 5, 6), "x")],
      },
      {
        file: machine("/w/b.ts"),
        edits: [edit({ ...at(2, 1, 2) }, "x"), edit(at(1, 1, 2), "x")],
      },
    ]);
    expect(failure).toBeUndefined();
    expect(p.textOf("/w/a.ts")).toBe("let x = 1;");
    expect(p.textOf("/w/b.ts")).toBe("x();\nx();");
    expect(p.files.get("/w/b.ts")).toBe("a();\na();");
    expect(p.log).toEqual([
      "load /w/b.ts",
      `edit ${String(p.bufferAt("/w/a.ts"))}`,
      `edit ${String(p.bufferAt("/w/b.ts"))}`,
    ]);
    const a = p.buffers.get(p.bufferAt("/w/a.ts") as number) as StringBuffer;
    a.undo();
    expect(a.getValue()).toBe("let a = 1;");
  });

  it("reads an edit through the file's final line end, which the buffer does not hold, as the buffer's end", async () => {
    // The server has `one\ntwo\n` (the lines each ended); the buffer, `one\ntwo`.
    const p = page({ "/w/a.ts": "one\ntwo" }, ["/w/a.ts"]);
    const whole = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 1,
    };
    expect(
      await p.applier.apply([
        { file: machine("/w/a.ts"), edits: [edit(whole, "ONE\nTWO\n")] },
      ]),
    ).toBeUndefined();
    expect(p.textOf("/w/a.ts")).toBe("ONE\nTWO");
    expect(
      await p.applier.apply([
        { file: machine("/w/a.ts"), edits: [edit(at(3, 1), "three\n")] },
      ]),
    ).toBeUndefined();
    expect(p.textOf("/w/a.ts")).toBe("ONE\nTWO\nthree");
  });

  it("refuses the whole edit when a version moved, changing nothing", async () => {
    const p = page({ "/w/a.ts": "a", "/w/b.ts": "b" }, ["/w/a.ts", "/w/b.ts"]);
    p.versions.set(p.bufferAt("/w/b.ts") as number, 5);
    expect(
      await p.applier.apply([
        {
          file: machine("/w/a.ts"),
          version: 1,
          edits: [edit(at(1, 1, 2), "x")],
        },
        {
          file: machine("/w/b.ts"),
          version: 4,
          edits: [edit(at(1, 1, 2), "y")],
        },
      ]),
    ).toBe(
      "E: 編集の作成後に /w/b.ts が変更されました（バージョン 4、現在 5）: 何も変更していません",
    );
    expect(p.textOf("/w/a.ts")).toBe("a");
    expect(p.textOf("/w/b.ts")).toBe("b");
  });

  it("does not put an edit made from the file on disk into a buffer with unsaved changes", async () => {
    // The server was never given b.ts: it read `one\ntwo` on disk, and the
    // person has typed a line above since.
    const p = page({ "/w/b.ts": "one\ntwo" }, ["/w/b.ts"]);
    p.typed("/w/b.ts", "zero\n");
    expect(
      await p.applier.apply([
        { file: machine("/w/b.ts"), edits: [edit(at(2, 1, 4), "TWO")] },
      ]),
    ).toMatch(/b\.ts .*保存/u);
    expect(p.textOf("/w/b.ts")).toBe("zero\none\ntwo");
  });

  it("does not put a versioned edit into a buffer typed in while the edit's other file was read", async () => {
    const p = page({ "/w/a.ts": "one\ntwo", "/w/b.ts": "b" }, ["/w/a.ts"]);
    const applied = p.applier.apply([
      {
        file: machine("/w/a.ts"),
        version: 1,
        edits: [edit(at(2, 1, 4), "TWO")],
      },
      { file: machine("/w/b.ts"), edits: [edit(at(1, 1, 2), "B")] },
    ]);
    p.typed("/w/a.ts", "zero\n");
    expect(await applied).toMatch(/a\.ts が変更されました/u);
    expect(p.textOf("/w/a.ts")).toBe("zero\none\ntwo");
    expect(p.textOf("/w/b.ts")).toBe("b");
  });

  it("goes on in the text its own earlier steps left, a file it moved included, but not in one typed in between", async () => {
    const steps: WorkspaceEdit = [
      {
        file: machine("/w/a.ts"),
        version: 2,
        edits: [edit(at(2, 1, 4), "ONE")],
      },
      { kind: "rename", from: machine("/w/a.ts"), to: machine("/w/b.ts") },
      { file: machine("/w/b.ts"), edits: [edit(at(1, 1, 5), "ZERO")] },
      { file: machine("/w/b.ts"), edits: [edit(at(2, 1, 4), "1")] },
    ];
    const p = page({ "/w/a.ts": "one" }, ["/w/a.ts"]);
    p.typed("/w/a.ts", "zero\n");
    expect(await p.applier.apply(steps)).toBeUndefined();
    expect(p.textOf("/w/b.ts")).toBe("ZERO\n1");

    const q = page({ "/w/a.ts": "one" }, ["/w/a.ts"]);
    q.typed("/w/a.ts", "zero\n");
    const { rename } = q.target;
    q.target.rename = (from, to) => {
      q.typed("/w/a.ts", "above\n");
      return rename(from, to);
    };
    expect(await q.applier.apply(steps)).toMatch(/変更されました/u);
    expect(q.textOf("/w/b.ts")).toBe("above\nzero\nONE");
  });

  it("refuses overlapping edits, a range not in the text, a container file and a file that cannot be opened", async () => {
    const p = page({ "/w/a.ts": "abc", "/w/x.bin": "" }, ["/w/a.ts"]);
    const on = (edits: TextEdit[]): WorkspaceEdit => [
      { file: machine("/w/a.ts"), edits },
    ];
    expect(
      await p.applier.apply(
        on([edit(at(1, 1, 3), "x"), edit(at(1, 2, 4), "y")]),
      ),
    ).toBe("E: /w/a.ts への編集に重なる変更があります");
    expect(await p.applier.apply(on([edit(at(3, 1), "x")]))).toMatch(
      /^E: \/w\/a\.ts への編集がテキストの範囲外です: /u,
    );
    expect(
      await p.applier.apply([
        { file: { on: "toolchain", path: "/usr/lib/x.ts" }, edits: [] },
      ]),
    ).toBe(
      "E: 編集はコンテナ内の /usr/lib/x.ts を変更しますが、エディタはまだそれを編集できません",
    );
    expect(
      await p.applier.apply([
        ...on([edit(at(1, 1, 2), "z")]),
        { file: machine("/w/x.bin"), edits: [] },
      ]),
    ).toBe("E: 編集のために /w/x.bin を開けません: not UTF-8");
    expect(p.textOf("/w/a.ts")).toBe("abc");
    // Two inserts at one place keep their order.
    expect(
      await p.applier.apply(on([edit(at(1, 2), "1"), edit(at(1, 2), "2")])),
    ).toBeUndefined();
    expect(p.textOf("/w/a.ts")).toBe("a12bc");
  });

  it("carries out file operations in order, editing the files they make and move", async () => {
    const p = page({ "/w/a.ts": "old", "/w/d/x": "x" }, ["/w/a.ts"]);
    expect(
      await p.applier.apply([
        { kind: "create", file: machine("/w/n.ts") },
        { file: machine("/w/n.ts"), edits: [edit(at(1, 1), "made")] },
        { kind: "rename", from: machine("/w/a.ts"), to: machine("/w/b.ts") },
        { file: machine("/w/b.ts"), edits: [edit(at(1, 1, 4), "new")] },
        { kind: "delete", file: machine("/w/d"), recursive: true },
      ]),
    ).toBeUndefined();
    expect(p.textOf("/w/n.ts")).toBe("made");
    expect(p.textOf("/w/b.ts")).toBe("new");
    expect(p.textOf("/w/a.ts")).toBeUndefined();
    expect([...p.files.keys()].sort()).toEqual(["/w/b.ts", "/w/n.ts"]);
  });

  it("does not rename a file onto the path of an unsaved buffer, nor removes what is there for it", async () => {
    const p = page({ "/w/a.ts": "a", "/w/b.ts": "b" }, ["/w/b.ts"]);
    p.modify("/w/b.ts");
    const from = machine("/w/a.ts");
    const to = machine("/w/b.ts");
    const op = { kind: "rename", from, to, overwrite: true } as const;
    expect(await p.applier.apply([op])).toMatch(
      /^E: .* に名前変更できません: b\.ts には、保存していない変更を持つバッファがあります。先にそのバッファを保存するか閉じてください$/u,
    );
    expect(p.log).toEqual([]);
  });

  it("does nothing to a path whose folder did not answer: it may be there", async () => {
    const p = page({ "/w/a.ts": "a" });
    p.target.list = () =>
      Promise.resolve({
        kind: "failed",
        reason: "接続が切れました",
        unanswered: true,
      });
    const file = machine("/w/a.ts");
    for (const op of [
      { kind: "delete", file, ignoreIfNotExists: true },
      { kind: "create", file, ignoreIfExists: true },
      { kind: "rename", from: machine("/w/b.ts"), to: file },
    ] as const)
      expect(await p.applier.apply([op])).toBe(
        "E: /w/a.ts があるか確かめられません: 接続が切れました",
      );
    expect(p.log).toEqual([]);
  });

  it("honours a file operation's options, and stops at the first that fails, saying how far it got", async () => {
    const p = page({ "/w/a.ts": "a", "/w/d/x": "x" });
    expect(
      await p.applier.apply([
        { kind: "create", file: machine("/w/a.ts"), ignoreIfExists: true },
        { kind: "delete", file: machine("/w/none"), ignoreIfNotExists: true },
        { kind: "create", file: machine("/w/a.ts"), overwrite: true },
      ]),
    ).toBeUndefined();
    expect(p.files.get("/w/a.ts")).toBe("");
    expect(
      await p.applier.apply([
        { kind: "create", file: machine("/w/c.ts") },
        { kind: "delete", file: machine("/w/d") },
        { kind: "create", file: machine("/w/e.ts") },
      ]),
    ).toBe(
      "E: /w/d を削除できません: フォルダが空ではなく、編集は中身を削除しません（編集はそこで停止: 1/3 ステップを実行済み）",
    );
    expect(p.files.has("/w/c.ts")).toBe(true);
    expect(p.files.has("/w/e.ts")).toBe(false);
    expect(
      await p.applier.apply([{ kind: "create", file: machine("/w/c.ts") }]),
    ).toBe("E: /w/c.ts を作成できません: 既に存在します");
  });

  it("makes a command's own buffer's edits through its context, the others' on the page's path", async () => {
    const p = page({ "/w/a.ts": "a a", "/w/b.ts": "a", "/w/c.ts": "a" }, [
      "/w/a.ts",
      "/w/b.ts",
    ]);
    const here = p.bufferAt("/w/a.ts") as number;
    const made: string[] = [];
    const rests: WorkspaceEdit[] = [];
    const rest = (left: WorkspaceEdit) => {
      rests.push(left);
    };
    const ctx = {
      buffer: Object.assign(p.buffers.get(here) as StringBuffer, { id: here }),
      edit: (range: Range, text: string) => {
        made.push(`${String(range.startColumn)}:${text}`);
      },
    };
    const rename = (file: string, version?: number): WorkspaceEdit[number] => ({
      file: machine(file),
      ...(version === undefined ? {} : { version }),
      edits: [edit(at(1, 1, 2), "b")],
    });
    // Every file loaded: all now.
    expect(
      p.applier.applyHere(
        [
          {
            file: machine("/w/a.ts"),
            version: 1,
            edits: [edit(at(1, 3, 4), "b"), edit(at(1, 1, 2), "b")],
          },
          rename("/w/b.ts", 1),
        ],
        ctx,
        rest,
      ),
    ).toBeUndefined();
    expect(made).toEqual(["1:b", "3:b"]);
    expect(rests).toEqual([]);
    expect(p.textOf("/w/b.ts")).toBe("b");
    // A version that moved refuses all, here's too.
    made.length = 0;
    expect(
      p.applier.applyHere([rename("/w/a.ts"), rename("/w/b.ts", 1)], ctx, rest),
    ).toMatch(/^E: 編集の作成後に \/w\/b\.ts が変更されました/u);
    expect(made).toEqual([]);
    // A file not loaded: here's now, the rest after.
    expect(
      p.applier.applyHere([rename("/w/a.ts"), rename("/w/c.ts")], ctx, rest),
    ).toBeUndefined();
    expect(made).toEqual(["1:b"]);
    // Nothing loaded inside the command: the rest is handed over.
    expect(p.log.some((line) => line.startsWith("load"))).toBe(false);
    expect(rests).toEqual([[rename("/w/c.ts")]]);
    expect(await p.applier.apply(rests[0])).toBeUndefined();
    expect(p.textOf("/w/c.ts")).toBe("b");
  });
});
