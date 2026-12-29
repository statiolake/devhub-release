import { oneWindow } from "../../tree.testKit";
import { machineFile } from "../../../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { addBuffer, updateBuffer } from "../../../session/buffers";
import { setModified } from "../../../session/session.testKit";
import { SessionStore } from "../../../session/host";
import { type Session, isModified } from "../../../session/model";
import { openPath } from "../../../session/open";
import { defineEx } from "../../registry";
import { jumpList } from "../../jumps";
import { vim } from "../../vim.testKit";

/** Buffer 1 as the file `/work/a.txt`, or untitled. */
function store(file = true, patch?: (s: Session) => Session): SessionStore {
  let s = oneWindow();
  if (file) s = openPath(s, { file: machineFile("a.txt") }).session;
  if (patch) s = patch(s);
  return new SessionStore({ session: s, effects: [] });
}

const writes = (s: SessionStore) =>
  s.effects.filter((effect) => effect.type === "writeBuffer");

describe(":w", () => {
  it("hands the page the buffer to write, checked", () => {
    const s = store();
    vim("a|bc", { session: s }).keys(":w<CR>").is("a|bc");
    expect(writes(s)).toEqual([
      { type: "writeBuffer", buffer: 1, force: false },
    ]);
  });

  it(":w! and :write! overwrite", () => {
    const s = store();
    vim("a|bc", { session: s }).keys(":w!<CR>:write!<CR>");
    expect(writes(s)).toEqual([
      { type: "writeBuffer", buffer: 1, force: true },
      { type: "writeBuffer", buffer: 1, force: true },
    ]);
  });

  it("writes once with N cursors", () => {
    const s = store();
    vim("|a\n‖b\n|c", { session: s }).keys(":w<CR>").is("|a\n‖b\n|c");
    expect(writes(s)).toHaveLength(1);
  });

  it("an untitled buffer has no file name: E32", () => {
    const s = store(false);
    const v = vim("a|bc", { session: s }).keys(":w<CR>");
    expect(v.engine.message).toEqual({
      text: "ファイル名がありません",
      code: "E32",
      error: true,
    });
    expect(writes(s)).toEqual([]);
  });

  it("a readonly buffer needs !: E45", () => {
    const s = store(true, (now) => updateBuffer(now, 1, { readOnly: true }));
    const v = vim("a|bc", { session: s }).keys(":w<CR>");
    expect(v.engine.message?.code).toBe("E45");
    expect(writes(s)).toEqual([]);
    v.keys(":w!<CR>");
    expect(writes(s)).toEqual([
      { type: "writeBuffer", buffer: 1, force: true },
    ]);
  });
});

const effects = (s: SessionStore) =>
  s.effects.filter((e) => e.type !== "loadBuffer" && e.type !== "openWindow");

describe(":w {file}, :w >>, :[range]w", () => {
  it("writes to another file without saving this one", () => {
    const s = store();
    vim("a|bc", { session: s }).keys(":w sub/other.txt<CR>");
    expect(effects(s)).toEqual([
      {
        type: "writeFile",
        buffer: 1,
        path: "/work/sub/other.txt",
        append: false,
        force: false,
        rename: false,
      },
    ]);
  });

  it("!, >> and >> alone (the buffer's own file)", () => {
    const s = store();
    vim("a|bc", { session: s }).keys(":w! x<CR>:w >> log<CR>:w>><CR>");
    expect(effects(s)).toMatchObject([
      { path: "/work/x", force: true, append: false },
      { path: "/work/log", force: false, append: true },
      { path: "/work/a.txt", force: false, append: true },
    ]);
  });

  it("names an untitled buffer, but only for the whole buffer", () => {
    const s = store(false);
    vim("a|bc\nd", { session: s }).keys(":w new.txt<CR>:1w part.txt<CR>");
    expect(effects(s)).toMatchObject([
      { path: "/work/new.txt", rename: true },
      { path: "/work/part.txt", rename: false, spans: [{ start: 1, end: 1 }] },
    ]);
  });

  it("no file another buffer has loaded (E139), whatever is written to it", () => {
    const s = store(
      true,
      (now) =>
        openPath(now, { file: machineFile("b.txt"), split: "below" }).session,
    );
    const v = vim("a|bc\nd", { session: s });
    for (const line of ["w b.txt", "w! b.txt", "w! >> b.txt", "1w! b.txt"]) {
      v.keys(`:${line}<CR>`);
      expect(v.engine.message?.code).toBe("E139");
    }
    expect(effects(s)).toEqual([]);
  });

  it("a file whose buffer is not loaded is written, but never a second buffer's", () => {
    const listed = (now: Session) =>
      addBuffer(now, machineFile("/work/b.txt")).session;
    const s = store(true, listed);
    vim("a|bc", { session: s }).keys(":w b.txt<CR>");
    expect(effects(s)).toMatchObject([{ path: "/work/b.txt" }]);
    const u = store(false, listed);
    const v = vim("a|bc", { session: u }).keys(":w b.txt<CR>");
    expect(v.engine.message?.code).toBe("E139");
    expect(effects(u)).toEqual([]);
  });

  it("a range writes those lines; a part of its own file needs ! (E140)", () => {
    const s = store();
    const v = vim("a|bc\nd\ne", { session: s }).keys(":2,3w part<CR>");
    expect(effects(s)).toMatchObject([
      { path: "/work/part", spans: [{ start: 2, end: 3 }] },
    ]);
    v.keys(":1w<CR>");
    expect(v.engine.message?.code).toBe("E140");
    v.keys(":1w!<CR>");
    expect(effects(s)).toHaveLength(2);
    expect(effects(s)[1]).toMatchObject({
      path: "/work/a.txt",
      force: true,
      spans: [{ start: 1, end: 1 }],
    });
  });

  it("a range covering the buffer is the whole buffer", () => {
    const s = store();
    vim("a|bc\nd", { session: s }).keys(":%w<CR>");
    expect(effects(s)).toEqual([
      { type: "writeBuffer", buffer: 1, force: false },
    ]);
  });

  it("an N-cursor :w to a file writes once, the lines of every cursor's range", () => {
    const s = store();
    vim("|a\n‖b\n|c", { session: s }).keys(":.w part<CR>");
    expect(effects(s)).toHaveLength(1);
    expect(effects(s)[0]).toMatchObject({
      spans: [
        { start: 1, end: 1 },
        { start: 2, end: 2 },
        { start: 3, end: 3 },
      ],
    });
  });

  it("%, %:h and ~ in the name; E499 without a file; ++enc is E474", () => {
    const s = store();
    const v = vim("a|bc", { session: s }).keys(":w %.bak<CR>:w %:h/n<CR>");
    expect(effects(s)).toMatchObject([
      { path: "/work/a.txt.bak" },
      { path: "/work/n" },
    ]);
    v.keys(":w ++enc=sjis x<CR>");
    expect(v.engine.message?.code).toBe("E474");
    const u = vim("a|bc", { session: store(false) }).keys(":w %<CR>");
    expect(u.engine.message?.code).toBe("E499");
  });

  it(":up writes a modified buffer only; :wa every modified one", () => {
    const s = store(true, (now) =>
      setModified(
        openPath(now, { file: machineFile("b.txt"), split: "below" }).session,
        1,
        true,
      ),
    );
    vim("a|bc", { session: s }).keys(":up<CR>");
    expect(effects(s)).toEqual([
      { type: "writeBuffer", buffer: 1, force: false },
    ]);
    vim("a|bc", { session: s }).keys(":wa!<CR>");
    expect(effects(s).slice(1)).toEqual([
      { type: "writeBuffer", buffer: 1, force: true },
    ]);
    const t = store(true, (now) => setModified(now, 1, false));
    vim("a|bc", { session: t }).keys(":up<CR>");
    expect(effects(t)).toEqual([]);
  });

  it(":wa says E141 for a modified untitled buffer", () => {
    const s = store(false, (now) => setModified(now, 1, true));
    const v = vim("a|bc", { session: s }).keys(":wa<CR>");
    expect(v.engine.message?.code).toBe("E141");
  });
});

describe(":wa over several buffers that cannot be written", () => {
  it("says each of them", () => {
    const s = store(false, (now) => {
      const { session } = addBuffer(now, machineFile("/work/b.txt"));
      const held = updateBuffer(session, 2, { readOnly: true });
      return setModified(setModified(held, 1, true), 2, true);
    });
    const v = vim("a|bc", { session: s }).keys(":wa<CR>");
    expect(v.engine.message?.text).toMatch(
      /^バッファ 1 .*。".*b\.txt" は読み取り専用/u,
    );
  });
});

describe(":sav", () => {
  it("writes the buffer to the file and becomes it", () => {
    const s = store();
    vim("a|bc", { session: s }).keys(":sav! b.txt<CR>");
    expect(effects(s)).toEqual([
      {
        type: "writeFile",
        buffer: 1,
        path: "/work/b.txt",
        append: false,
        force: true,
        rename: true,
      },
    ]);
  });

  it("needs a name (E471) and not one another buffer has (E139)", () => {
    const s = store(
      true,
      (now) =>
        openPath(now, { file: machineFile("b.txt"), split: "below" }).session,
    );
    const v = vim("a|bc", { session: s }).keys(":sav<CR>");
    expect(v.engine.message?.code).toBe("E471");
    v.keys(":sav b.txt<CR>");
    expect(v.engine.message?.code).toBe("E139");
    expect(effects(s).filter((e) => e.type === "writeFile")).toEqual([]);
  });
});

describe(":r", () => {
  it("reads below the line, :0r above the first, :r alone the buffer's file", () => {
    const s = store();
    vim("a\n|b\nc", { session: s }).keys(":r x<CR>:0r x<CR>:r<CR>");
    expect(effects(s)).toEqual([
      { type: "readFileInto", buffer: 1, path: "/work/x", after: [2] },
      { type: "readFileInto", buffer: 1, path: "/work/x", after: [0] },
      { type: "readFileInto", buffer: 1, path: "/work/a.txt", after: [2] },
    ]);
  });

  it("reads below each cursor's line with N cursors", () => {
    const s = store();
    vim("|a\nb\n‖c", { session: s }).keys(":r x<CR>");
    expect(effects(s)).toEqual([
      { type: "readFileInto", buffer: 1, path: "/work/x", after: [1, 3] },
    ]);
  });
});

describe(":e, :ene", () => {
  it(":e {file} opens it in the window, a hidden modified buffer keeps its changes", () => {
    const s = store(true, (now) => setModified(now, 1, true));
    vim("a|bc", { session: s }).keys(":e b.txt<CR>");
    expect(effects(s)).toEqual([{ type: "loadBuffer", buffer: 2 }].slice(1));
    expect(s.state.buffers.get(2)?.file?.path).toBe("/work/b.txt");
    expect(isModified(s.state.buffers.get(1)!)).toBe(true);
  });

  it(":e re-edits: reloadBuffer; E37 when modified, :e! anyway; E32 untitled", () => {
    const s = store(true, (now) => setModified(now, 1, true));
    const v = vim("a|bc", { session: s }).keys(":e<CR>");
    expect(v.engine.message?.code).toBe("E37");
    v.keys(":e!<CR>:e! %<CR>");
    expect(effects(s)).toEqual([
      { type: "reloadBuffer", buffer: 1 },
      { type: "reloadBuffer", buffer: 1 },
    ]);
    const u = vim("a|bc", { session: store(false) }).keys(":e<CR>");
    expect(u.engine.message?.code).toBe("E32");
  });

  it(":reopen {encoding} reads it again in that encoding; E474 for one not in the list; E37 when modified", () => {
    const s = store(true, (now) => setModified(now, 1, true));
    const v = vim("a|bc", { session: s }).keys(":reopen shift_jis<CR>");
    expect(v.engine.message?.code).toBe("E37");
    v.keys(":reopen sjis<CR>");
    expect(v.engine.message?.code).toBe("E474");
    v.keys(":reopen! euc-jp<CR>");
    expect(effects(s)).toEqual([
      { type: "reloadBuffer", buffer: 1, encoding: "euc-jp" },
    ]);
    const u = vim("a|bc", { session: store(false) }).keys(":reopen utf-8<CR>");
    expect(u.engine.message?.code).toBe("E32");
  });

  it(":ene shows a new empty buffer", () => {
    const s = store();
    vim("a|bc", { session: s }).keys(":ene<CR>");
    expect(s.state.buffers.get(2)?.kind).toBe("untitled");
  });
});

describe("ZZ and ZQ", () => {
  const said: string[] = [];
  const entries = [
    defineEx({
      name: "xit",
      title: "xit",
      english: "test",
      abbreviation: "x",
      bang: true,
      run: (ctx, command) => {
        said.push(`x${command.bang ? "!" : ""}`);
        ctx.message("xit");
      },
    }),
    defineEx({
      name: "quit",
      title: "quit",
      english: "test",
      abbreviation: "q",
      bang: true,
      run: (_ctx, command) => {
        said.push(`q${command.bang ? "!" : ""}`);
      },
    }),
  ];

  it("ZZ is :x and ZQ is :q!, once with N cursors", () => {
    said.length = 0;
    vim("|a\n‖b", { entries }).keys("ZZ").is("|a\n‖b");
    vim("|a\n‖b", { entries }).keys("ZQ");
    expect(said).toEqual(["x", "q!"]);
  });
});

describe(":e and :b are jumps", () => {
  it(":e {file} puts where the cursor was on the jump list", () => {
    const s = store();
    const v = vim("a\nb\n|c", { session: s }).keys(":e other.txt<CR>");
    expect(v.services?.state.get(jumpList, 1).entries).toEqual([
      { buffer: 1, pos: { lineNumber: 3, column: 1 } },
    ]);
  });

  it(":b N puts where the cursor was on the jump list; :b of this buffer does not", () => {
    const s = store(
      true,
      (now) => addBuffer(now, machineFile("b.txt")).session,
    );
    const v = vim("a\n|b", { session: s }).keys(":b 1<CR>");
    expect(v.services?.state.get(jumpList, 1).entries).toEqual([]);
    v.keys(":b 2<CR>");
    expect(v.services?.state.get(jumpList, 1).entries).toEqual([
      { buffer: 1, pos: { lineNumber: 2, column: 1 } },
    ]);
  });
});

describe("container files", () => {
  /** Buffer 1 as the container file `/etc/hosts`. */
  const inContainer = () =>
    store(
      false,
      (now) =>
        openPath(now, { file: { on: "toolchain", path: "/etc/hosts" } })
          .session,
    );

  it(":e container:/… opens one, apart from the machine's file of that path; :sp and :tabe too", () => {
    const s = store();
    const v = vim("a|bc", { session: s }).keys(
      ":e container:/etc/../etc/hosts<CR>",
    );
    expect(v.engine.message).toBeUndefined();
    expect(s.state.buffers.get(2)).toMatchObject({
      kind: "file",
      file: { on: "toolchain", path: "/etc/hosts" },
    });
    v.keys(":e /etc/hosts<CR>");
    expect(s.state.buffers.get(3)).toMatchObject({
      file: machineFile("/etc/hosts"),
    });
    expect(s.state.buffers.get(3)?.file?.on).toBe("machine");
    v.keys(":sp container:/etc/hosts<CR>:tabe container:/etc/passwd<CR>");
    expect(s.state.buffers.size).toBe(4);
    expect(s.state.buffers.get(4)).toMatchObject({
      file: { on: "toolchain", path: "/etc/passwd" },
    });
  });

  it("names it absolute; its own :e and :w are its own, %-expanded too", () => {
    const s = inContainer();
    const v = vim("a|bc", { session: s }).keys(":e container:etc/hosts<CR>");
    expect(v.engine.message?.text).toBe(
      "コンテナ内のファイルは絶対パスで指定します: container:etc/hosts",
    );
    v.keys(":w<CR>:w %<CR>:e! %<CR>");
    expect(effects(s)).toEqual([
      { type: "writeBuffer", buffer: 1, force: false },
      { type: "writeBuffer", buffer: 1, force: false },
      { type: "reloadBuffer", buffer: 1 },
    ]);
  });

  it("is written whole: :w to a machine file copies it, :r, :sav and a part are refused", () => {
    const s = inContainer();
    const v = vim("a\n|b", { session: s }).keys(":w /work/copy<CR>");
    expect(effects(s)).toEqual([
      {
        type: "writeFile",
        buffer: 1,
        path: "/work/copy",
        append: false,
        force: false,
        rename: false,
      },
    ]);
    v.keys(":1w! %<CR>");
    expect(v.engine.message?.text).toBe(
      "コンテナ内のファイルは :w で全体を書き込みます",
    );
    v.keys(":r<CR>");
    expect(v.engine.message?.text).toBe(
      ":r はマシン上のファイルを受け付けます。container:/etc/hosts ではありません",
    );
    v.keys(":r container:/etc/passwd<CR>");
    expect(v.engine.message?.text).toBe(
      ":r はマシン上のファイルを受け付けます。container:/etc/passwd ではありません",
    );
    v.keys(":sav container:/tmp/x<CR>");
    expect(v.engine.message?.text).toBe(
      ":sav はマシン上のファイルを受け付けます。container:/tmp/x ではありません",
    );
    const u = vim("a|bc", { session: store() }).keys(":w container:/x<CR>");
    expect(u.engine.message?.text).toBe(
      ":w はマシン上のファイルを受け付けます。container:/x ではありません",
    );
    expect(effects(s)).toHaveLength(1);
  });
});
