/**
 * Async results in the engine (`docs/language-servers.md` "Async
 * results"): `ChangeContext.awaitResult` and `MotionResult.defer`, through
 * stand-ins for the entries the LSP tasks write (`=` with a formatter,
 * `:lsp format`, and a deferred motion: `gd` with a definition provider,
 * as it was before it became Neovim's text search only), each waiting for
 * a `FakePending` the test answers.
 */

import { machineFile } from "../../model/workspaceFile";
import { oneWindow } from "./tree.testKit";
import { describe, expect, it } from "vitest";
import { bufferFlags, bufferOfFile, editBuffer } from "../session/buffers";
import { SessionStore } from "../session/host";
import {
  bufferName,
  currentBuffer,
  currentWindow,
  withWindow,
  type Session,
  type SessionStep,
} from "../session/model";
import { openPath } from "../session/open";
import { diagnosticFloat } from "./actions/diagnostic";
import { CANNOT_WAIT } from "./engineCore";
import { jumpList } from "./jumps";
import { allPending, DEADLINE_MS, type JumpLocation } from "./pending";
import { defineEx, defineMotion, defineOperator } from "./registry";
import { FakePending } from "./pending.testKit";
import { vim, type Vim } from "./vim.testKit";

/** The requests the stand-ins made, the last one last. */
class Server {
  readonly requests: FakePending<unknown>[] = [];
  request<T>(what: string): FakePending<T> {
    const p = new FakePending<T>("fake-ls", what);
    this.requests.push(p as FakePending<unknown>);
    return p;
  }
  last<T>(): FakePending<T> {
    const p = this.requests.at(-1);
    if (!p) throw new Error("no request was made");
    return p as FakePending<T>;
  }
}

/**
 * `=` with a formatter: `!` at the end of the first target line at once,
 * then each target line prefixed with the answer.
 */
function format(server: Server) {
  return defineOperator({
    id: "reindent",
    keys: ["="],
    run(ctx, targets) {
      const first = targets[0];
      const top =
        first.type === "char" ? first.range.startLineNumber : first.startLine;
      const end = ctx.buffer.getLineMaxColumn(top);
      ctx.edit(
        {
          startLineNumber: top,
          startColumn: end,
          endLineNumber: top,
          endColumn: end,
        },
        "!",
      );
      const lines = targets.flatMap((t) => {
        if (t.type === "char") return [t.range.startLineNumber];
        const out: number[] = [];
        for (let l = t.startLine; l <= t.endLine; l++) out.push(l);
        return out;
      });
      ctx.awaitResult(
        server.request<string>("textDocument/formatting"),
        (after, prefix) => {
          for (const l of lines) {
            after.edit(
              {
                startLineNumber: l,
                startColumn: 1,
                endLineNumber: l,
                endColumn: 1,
              },
              prefix,
            );
          }
        },
        { deadlineMs: DEADLINE_MS.long },
      );
    },
  });
}

/** `gd` with a definition provider: deferred, except after an operator or in visual mode. */
function definition(server: Server) {
  return defineMotion({
    id: "localDeclaration",
    keys: ["gd"],
    type: "exclusive",
    jump: true,
    run(ctx, cursor) {
      if (ctx.operator !== undefined || ctx.mode !== "normal") {
        return { pos: { lineNumber: 1, column: 1 } };
      }
      return {
        pos: cursor.head,
        defer: server.request<JumpLocation>("定義"),
      };
    },
  });
}

/** `gD` that always defers: for the executor's refusal after an operator. */
function alwaysDefers(server: Server) {
  return defineMotion({
    id: "globalDeclaration",
    keys: ["gD"],
    type: "exclusive",
    run(_ctx, cursor) {
      return {
        pos: cursor.head,
        defer: server.request<JumpLocation>("textDocument/declaration"),
      };
    },
  });
}

/** `:lspwait`: waits, then says the answer. */
function lspWait(server: Server) {
  return defineEx({
    name: "lspwait",
    title: "lspwait",
    english: "test",
    args: "none",
    run(ctx) {
      ctx.awaitResult(
        server.request<string>("textDocument/formatting"),
        (after, text) => {
          after.message(text);
        },
        { deadlineMs: DEADLINE_MS.long },
      );
    },
  });
}

function waitingVim(
  notation: string,
  session?: SessionStore,
): { v: Vim; server: Server } {
  const server = new Server();
  const v = vim(notation, {
    entries: [
      format(server),
      definition(server),
      // The stand-in has Vim's `gd`; the Editor's is the diagnostics.
      { ...diagnosticFloat, keys: [] },
      alwaysDefers(server),
      lspWait(server),
    ],
    session,
  });
  return { v, server };
}

const said = (v: Vim) => v.engine.message?.text;

describe("a waiting command", () => {
  it("holds the keys typed meanwhile and gives them after the answer", async () => {
    const { v, server } = waitingVim("|a\nb\nc");
    v.keys("=j");
    expect(v.engine.waiting).toBe(true);
    expect(v.engine.waitingFor).toEqual({
      server: "fake-ls",
      what: "textDocument/formatting",
      busy: false,
    });
    // its own edit is there at once; the keys wait
    v.keys("jx").is("|a!\nb\nc");
    await server.last<string>().answer("> ");
    expect(v.engine.waiting).toBe(false);
    // the answer's prefix went in before the cursor; then `jx`
    v.is("> a!\n>| \nc");
  });

  it("joins the answer's edits to the command's undo step", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    await server.last<string>().answer("> ");
    v.is("> |a!\n> b");
    v.keys("u").is("|a\nb");
  });

  it("shows the wait in the status bar once it has lasted the clock's threshold", () => {
    const { v } = waitingVim("|a\nb");
    v.keys("=j");
    v.clock.tick(v.clock.waitAfterMs - 1);
    expect(v.engine.waitingFor?.busy).toBe(false);
    v.clock.tick(1);
    expect(v.engine.waitingFor?.busy).toBe(true);
  });

  it("<C-c> cancels: Interrupted, the typed keys dropped and said, a late answer ignored", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    v.keys("dd");
    v.keys("<C-c>");
    const p = server.last<string>();
    expect(p.cancelled).toBe(1);
    expect(v.engine.waiting).toBe(false);
    expect(v.engine.lastFailed).toBe(true);
    expect(said(v)).toBe(
      "割込まれました (待機中に入力した 2 個のキーを破棄しました)",
    );
    // the edit made before it waited stays, as one undo step
    v.is("|a!\nb");
    await p.answer("> ");
    v.is("|a!\nb");
    v.keys("u").is("|a\nb");
    // the keys go to commands again
    v.keys("dd").is("|b");
  });

  it("misses its deadline: who did not answer what, in how long", () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=jx");
    v.clock.tick(DEADLINE_MS.long);
    expect(server.last().cancelled).toBe(1);
    expect(v.engine.waiting).toBe(false);
    expect(said(v)).toBe(
      "E: fake-ls が textDocument/formatting に 30 秒以内に応答しませんでした (待機中に入力した 1 個のキーを破棄しました)",
    );
    expect(v.clock.pending).toBe(0);
  });

  it("refuses a stale answer: the buffer changed while it waited", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    // an external reload
    v.buffer.pushEditOperations(
      v.cursors,
      [
        {
          range: {
            startLineNumber: 2,
            startColumn: 1,
            endLineNumber: 2,
            endColumn: 2,
          },
          text: "B",
        },
      ],
      () => v.cursors,
    );
    await server.last<string>().answer("> ");
    expect(said(v)).toBe("E: fake-ls を待つ間にバッファが変更されました");
    v.is("|a!\nB");
  });

  it("a person's wait has no deadline and no busy status", () => {
    const server = new Server();
    const v = vim("|a\nb", {
      entries: [
        defineEx({
          name: "choose",
          title: "choose",
          english: "test",
          args: "none",
          run(ctx) {
            ctx.awaitResult(
              server.request<string>("quick pick"),
              () => undefined,
              { deadlineMs: "person" },
            );
          },
        }),
      ],
    });
    v.keys(":choose<CR>");
    expect(v.engine.waiting).toBe(true);
    v.clock.tick(10 * 60 * 60 * 1000);
    expect(v.engine.waiting).toBe(true);
    expect(v.engine.waitingFor?.busy).toBe(false);
    expect(v.clock.pending).toBe(0);
  });

  it("ignoreChanges takes the answer though the buffer changed", async () => {
    const server = new Server();
    const v = vim("|a\nb", {
      entries: [
        defineEx({
          name: "run",
          title: "run",
          english: "test",
          args: "none",
          run(ctx) {
            ctx.awaitResult(
              server.request<string>("workspace/executeCommand"),
              (after, text) => {
                after.message(text);
              },
              { deadlineMs: DEADLINE_MS.long, ignoreChanges: true },
            );
          },
        }),
      ],
    });
    v.keys(":run<CR>");
    v.buffer.pushEditOperations(
      v.cursors,
      [
        {
          range: {
            startLineNumber: 2,
            startColumn: 1,
            endLineNumber: 2,
            endColumn: 2,
          },
          text: "B",
        },
      ],
      () => v.cursors,
    );
    await server.last<string>().answer("done");
    expect(said(v)).toBe("done");
  });

  it("fails with the server's error, in its words", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    await server.last<string>().fail("no formatter for this file");
    expect(said(v)).toBe("E: fake-ls: no formatter for this file");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.waiting).toBe(false);
  });

  it("a click while it waits moves nothing", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    v.engine.handleViewCursors({
      cursors: [
        {
          head: { lineNumber: 2, column: 1 },
          anchor: { lineNumber: 2, column: 1 },
        },
      ],
      primary: 0,
    });
    await server.last<string>().answer("");
    v.is("|a!\nb");
  });

  it("a held : opens the command line, the held keys typing it", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    v.keys(":s/a/x");
    await server.last<string>().answer("");
    expect(v.engine.awaitedLine).toBe(":");
    expect(v.engine.lineStart).toBe("s/a/x");
    v.keys("/<CR>").is("|x!\nb");
  });

  it("a held : line that ends runs", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=j");
    v.keys(":s/a/x/<CR>");
    await server.last<string>().answer("");
    expect(v.engine.awaitedLine).toBeUndefined();
    v.is("|x!\nb");
  });

  it("a held line that stops a recording leaves itself out of the macro", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("qa=j");
    v.keys(":action:macroRecord<CR>");
    await server.last<string>().answer("");
    expect(v.engine.recording).toBeUndefined();
    expect(v.register("a")).toMatchObject({ values: [["=j"]] });
  });

  it("a line held keys began and the page ended leaves both out of the macro", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("qa=j");
    v.keys(":action:macro");
    await server.last<string>().answer("");
    v.keys("Record<CR>");
    expect(v.engine.recording).toBeUndefined();
    expect(v.register("a")).toMatchObject({ values: [["=j"]] });
  });
});

describe("repeating and replaying", () => {
  it("`.` of a waiting `=` waits again", async () => {
    const { v, server } = waitingVim("|a\nb\nc\nd");
    v.keys("=j");
    await server.last<string>().answer("> ");
    v.keys("jj.");
    expect(v.engine.waiting).toBe(true);
    expect(server.requests).toHaveLength(2);
    await server.last<string>().answer("# ");
    v.is("> a!\n> b\n# |c!\n# d");
  });

  it("a failed answer records no `.`", async () => {
    const { v, server } = waitingVim("|a\nb\nc");
    v.keys("=j");
    await server.last<string>().fail("no");
    v.keys("j.");
    expect(server.requests).toHaveLength(1);
  });

  it("qa=jq2@a: the macro waits, resumes, waits again and resumes", async () => {
    const { v, server } = waitingVim("|a\nb\nc\nd");
    v.keys("qa=j");
    // `q` typed while it waits is held, and recorded once given
    v.keys("q");
    await server.last<string>().answer("1");
    expect(v.engine.recording).toBeUndefined();
    v.keys("u").is("|a\nb\nc\nd");
    v.keys("2@a");
    expect(server.requests).toHaveLength(2);
    // typed meanwhile: after the macro's rest
    v.keys("G");
    await server.last<string>().answer("2");
    expect(server.requests).toHaveLength(3);
    expect(v.engine.waiting).toBe(true);
    await server.last<string>().answer("3");
    expect(v.engine.waiting).toBe(false);
    v.is("32a!!\n32b\nc\n|d");
  });

  it("a failure stops the macro, and drops what was typed", async () => {
    const { v, server } = waitingVim("|a\nb\nc");
    v.keys("qa=jjq");
    await server.last<string>().answer("");
    v.keys("gg");
    v.keys("@ax");
    await server.last<string>().fail("down");
    expect(server.requests).toHaveLength(2);
    expect(said(v)).toBe(
      "E: fake-ls: down (待機中に入力した 1 個のキーを破棄しました)",
    );
    // the macro's `j` did not run
    expect(v.cursors.cursors[0].head.lineNumber).toBe(1);
  });

  it("fed keys go on after the answer (the rest of a mapping-like feed)", async () => {
    const { v, server } = waitingVim("|a\nb\nc");
    v.keys("qa=jjxq");
    await server.last<string>().answer("");
    // recorded: =jjx (the x its own undo step, after the wait's)
    v.keys("u").is("a!\n|b\nc");
    v.keys("u").is("|a\nb\nc");
    v.keys("@a");
    expect(v.engine.waiting).toBe(true);
    await server.last<string>().answer("-");
    v.is("-a!\n|-\nc");
  });
});

describe("keys fed without the person's bindings (a keys binding's)", () => {
  it("keep going without them after a wait among them", async () => {
    const server = new Server();
    const v = vim("|ab\ncd\nef", {
      entries: [format(server)],
      bindings: [
        // The person's x deletes a line; Q's keys are DevHub's own (noremap).
        { keys: "x", in: "normal", command: "keys", args: ["dd"] },
        { keys: "Q", in: "normal", command: "keys", args: ["=jx"] },
      ],
    });
    v.keys("Q");
    expect(v.engine.waiting).toBe(true);
    await server.last<string>().answer("");
    // DevHub's x after the answer: one character, not the person's dd.
    expect(v.engine.buffer.getLineCount()).toBe(3);
  });
});

describe("where it may not wait", () => {
  it(":normal and :g/x/normal refuse", () => {
    const { v, server } = waitingVim("|ax\nb");
    v.keys(":normal =j<CR>");
    expect(said(v)).toBe(CANNOT_WAIT);
    expect(server.last().cancelled).toBe(1);
    expect(v.engine.waiting).toBe(false);
    v.keys(":g/x/normal =j<CR>");
    expect(said(v)).toBe(CANNOT_WAIT);
    expect(v.engine.waiting).toBe(false);
  });

  it("an ex command waits, and the rest of its line after it; never inside :g", async () => {
    const { v, server } = waitingVim("|a");
    v.keys(":lspwait<CR>");
    expect(v.engine.waiting).toBe(true);
    await server.last<string>().answer("formatted");
    expect(said(v)).toBe("formatted");
    // The rest of the line waits for the answer, as a key typed after it
    // would (the one rule of a command that waits).
    v.keys(":lspwait | s/a/b/<CR>");
    expect(v.engine.waiting).toBe(true);
    v.is("|a");
    await server.last<string>().answer("again");
    v.is("|b");
    v.keys(":g/b/lspwait<CR>");
    expect(said(v)).toBe(CANNOT_WAIT);
  });

  it("a macro's ex line waits and goes on", async () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("qa:lspwait<CR>jq");
    await server.last<string>().answer("one");
    v.keys("gg@a");
    expect(v.engine.waiting).toBe(true);
    await server.last<string>().answer("two");
    expect(said(v)).toBe("two");
    v.is("a\n|b");
  });
});

describe("a deferred motion", () => {
  function store(): SessionStore {
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = must(editBuffer(s, { buffer: 1 }));
    s = withWindow(s, { ...currentWindow(s), alternate: undefined });
    return new SessionStore({ session: s, effects: [] });
  }

  it("jumps in this buffer, one cursor, on the jump list", async () => {
    const s = store();
    const { v, server } = waitingVim("a|b\nc|d\nef", s);
    v.keys("gd");
    expect(v.engine.waitingFor?.what).toBe("定義");
    // the primary's (the first cursor's); the other is cancelled
    const [primary, other] = server.requests;
    expect(other.cancelled).toBe(1);
    await (primary as FakePending<JumpLocation>).answer({
      pos: { lineNumber: 3, column: 2 },
    });
    v.is("ab\ncd\ne|f");
    expect(v.services?.state.get(jumpList, 1).entries.at(-1)).toEqual({
      buffer: 1,
      pos: { lineNumber: 1, column: 2 },
    });
  });

  it("waits for the primary's answer and cancels the others", () => {
    const { v, server } = waitingVim("a|b\nc|d");
    v.keys("gd");
    expect(server.requests).toHaveLength(2);
    expect(server.requests.filter((r) => r.cancelled > 0)).toHaveLength(1);
  });

  it("jumps into another buffer and into a file by its path", async () => {
    const s = store();
    const { v, server } = waitingVim("a|b\ncd", s);
    v.keys("gd");
    await server.last<JumpLocation>().answer({
      buffer: 2,
      pos: { lineNumber: 3, column: 2 },
    });
    expect(currentBuffer(s.state).number).toBe(2);
    expect(
      currentWindow(s.state).cursorsByBuffer.get(2)?.cursors[0].head,
    ).toEqual({ lineNumber: 3, column: 2 });
    expect(v.services?.state.get(jumpList, 1).entries.at(-1)).toEqual({
      buffer: 1,
      pos: { lineNumber: 1, column: 2 },
    });

    const s2 = store();
    const w = waitingVim("a|b", s2);
    w.v.keys("gd");
    await w.server.last<JumpLocation>().answer({
      file: { on: "machine", path: "/work/src/c.ts" },
      pos: { lineNumber: 1, column: 1 },
    });
    expect(currentBuffer(s2.state).file?.path).toBe("/work/src/c.ts");
  });

  it("opens a definition outside every mount as a marked container file", async () => {
    const s = store();
    const { v, server } = waitingVim("a|b", s);
    v.keys("gd");
    await server.last<JumpLocation>().answer({
      file: { on: "toolchain", path: "/usr/lib/rustlib/src/lib.rs" },
      pos: { lineNumber: 4, column: 3 },
    });
    expect(said(v)).toBeUndefined();
    const opened = currentBuffer(s.state);
    expect(opened).toMatchObject({
      kind: "file",
      file: { on: "toolchain", path: "/usr/lib/rustlib/src/lib.rs" },
    });
    expect(bufferName(s.state, opened)).toBe(
      "container:/usr/lib/rustlib/src/lib.rs",
    );
    expect(bufferFlags(s.state, opened)).toBe(" %a  c");
    expect(
      currentWindow(s.state).cursorsByBuffer.get(opened.number)?.cursors[0]
        .head,
    ).toEqual({ lineNumber: 4, column: 3 });
    // The machine's file of the same path is another buffer.
    expect(
      bufferOfFile(s.state, machineFile("/usr/lib/rustlib/src/lib.rs")),
    ).toBe(undefined);
  });

  it("is a text search after an operator (its own answer); no defer there", () => {
    const { v, server } = waitingVim("ab|c");
    v.keys("dgd").is("|c");
    expect(server.requests).toHaveLength(0);
    expect(() => v.keys("dgD")).toThrow(/deferred after the operator/u);
    expect(server.last().cancelled).toBe(1);
    expect(v.engine.waiting).toBe(false);
  });
});

describe("allPending", () => {
  it("answers in order; the first error cancels the others", async () => {
    const a = new FakePending<number>();
    const b = new FakePending<number>();
    const both = allPending([a, b]);
    await b.answer(2);
    await a.answer(1);
    await expect(both.settled).resolves.toEqual([1, 2]);

    const c = new FakePending<number>();
    const d = new FakePending<number>();
    const failing = allPending([c, d]);
    const settled = failing.settled.catch((e: unknown) => e);
    await c.fail("no");
    expect(await settled).toEqual(new Error("no"));
    expect(d.cancelled).toBe(1);
  });
});

describe("an engine that goes", () => {
  it("abandon ends its wait: the keys go to commands again", () => {
    const { v, server } = waitingVim("|a\nb");
    v.keys("=jdd");
    v.engine.abandon();
    expect(server.last().cancelled).toBe(1);
    expect(v.engine.waiting).toBe(false);
    v.keys("x").is("|!\nb");
  });
});

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}
