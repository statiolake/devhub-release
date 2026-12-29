/**
 * The engine loop on its own, with a table keymap and a small executor of
 * this file's (the registries' executor is `execute.ts`, tested with the
 * entries): modes stay consistent, and escape cancels one thing at a time.
 */

import { describe, expect, it, vi } from "vitest";
import type { EngineCore, Executor } from "./engineCore";
import { parseKeys } from "./keys";
import type { Command, Target } from "./parser";
import { tableKeymap } from "./tableKeymap.testKit";
import { vim as harness, type Vim } from "./vim.testKit";
import type { Cursor, Range } from "./types";

const op = (id: string) =>
  ({ kind: "operator", id, charsAfterTarget: 0 }) as const;
const motion = (id: string, chars = 0) =>
  ({ kind: "motion", id, chars }) as const;
const action = (id: string, chars = 0) =>
  ({ kind: "action", id, chars }) as const;

const keymap = tableKeymap({
  normal: {
    d: op("delete"),
    c: op("change"),
    l: motion("right"),
    j: motion("down"),
    w: motion("word"),
    gg: motion("top"),
    f: motion("find", 1),
    "/": { kind: "motion", id: "search", chars: 0, line: "/" },
    r: action("replace", 1),
    q: action("record", 1),
    ":": { kind: "action", id: "ex", chars: 0, line: ":" },
    i: action("insert"),
    A: action("appendEnd"),
    o: action("openBelow"),
    v: action("visual"),
    V: action("visualLine"),
    x: { kind: "alias", id: "x", keys: parseKeys("dl") },
    "<C-t>": action("throw"),
  },
  visual: {
    d: op("delete"),
    j: motion("down"),
    l: motion("right"),
    v: action("visual"),
    V: action("visualLine"),
    "<C-t>": action("throw"),
  },
  operator: {
    l: motion("right"),
    j: motion("down"),
    w: motion("word"),
    "/": { kind: "motion", id: "search", chars: 0, line: "/" },
    d: { kind: "operatorLine" },
    c: { kind: "operatorLine" },
  },
  textObject: { w: { kind: "textObject", id: "word" } },
  insert: {
    "<Char>": { kind: "insert", id: "type", chars: 0 },
  },
});

/** Where `motion` takes a cursor, or `undefined`. */
function move(core: EngineCore, id: string, c: Cursor, op: boolean) {
  const line = core.buffer.getLineContent(c.head.lineNumber);
  const at = c.head;
  switch (id) {
    case "right": {
      const max = op ? line.length + 1 : line.length;
      return at.column < max ? { ...at, column: at.column + 1 } : undefined;
    }
    case "down":
      return at.lineNumber < core.buffer.getLineCount()
        ? { lineNumber: at.lineNumber + 1, column: at.column }
        : undefined;
    case "word": {
      const i = line.indexOf(" ", at.column - 1);
      return i < 0 ? undefined : { ...at, column: i + 2 };
    }
    case "top":
      return { lineNumber: 1, column: 1 };
    default:
      return at;
  }
}

function targetRange(core: EngineCore, target: Target, c: Cursor): Range {
  if (target.kind === "line" || target.kind === "selection") {
    const lineNumber = c.head.lineNumber;
    return {
      startLineNumber: lineNumber,
      startColumn: 1,
      endLineNumber: lineNumber,
      endColumn: core.buffer.getLineMaxColumn(lineNumber),
    };
  }
  const to =
    target.kind === "motion"
      ? (move(core, target.id, c, true) ?? c.head)
      : c.head;
  return {
    startLineNumber: c.head.lineNumber,
    startColumn: c.head.column,
    endLineNumber: to.lineNumber,
    endColumn: to.column,
  };
}

const execute: Executor = (command: Command, core) => {
  const set = core.cursors;
  const edit = (ranges: Range[], text = "") => {
    core.buffer.pushEditOperations(
      set,
      ranges.map((range) => ({ range, text })),
      () => set,
    );
  };
  switch (command.kind) {
    case "motion": {
      let failed = true;
      core.setCursors({
        ...set,
        cursors: set.cursors.map((c) => {
          const head = move(core, command.id, c, false);
          if (!head) return c;
          failed = false;
          return {
            ...c,
            head,
            anchor: core.mode === "normal" ? head : c.anchor,
          };
        }),
      });
      return { failed };
    }
    case "operator": {
      edit(set.cursors.map((c) => targetRange(core, command.target, c)));
      core.setMode(command.id === "change" ? "insert" : "done");
      return { failed: false };
    }
    case "action":
      switch (command.id) {
        case "insert":
        case "appendEnd":
        case "openBelow":
          core.setMode("insert");
          return { failed: false };
        case "visual":
        case "visualLine":
          core.setMode(command.id);
          return { failed: false };
        case "replace":
          edit(
            set.cursors.map((c) => ({
              startLineNumber: c.head.lineNumber,
              startColumn: c.head.column,
              endLineNumber: c.head.lineNumber,
              endColumn: c.head.column + 1,
            })),
            command.chars[0],
          );
          return { failed: false };
        case "throw":
          throw new Error("the command threw");
        default:
          return { failed: false };
      }
    case "insert":
      core.view.insert.type(command.chars[0]);
      core.takeInsertCursors();
      return { failed: false };
    case "textObject":
      return { failed: false };
    case "feed":
      for (const part of command.parts) {
        if (part.kind !== "keys")
          throw new Error("the test executor runs no DevHub command");
        if (core.feedKeys(part.keys, { noremap: part.noremap }).failed)
          return { failed: true };
      }
      return { failed: false };
  }
};

const vim = (text: string) => harness(text, { keymap, execute });

/** Plain normal mode: nothing pending, one mode, no selection on screen. */
function plainNormal(v: Vim, what: string) {
  expect(v.mode, what).toBe("normal");
  expect(v.engine.pending, what).toBe(false);
  expect(v.engine.awaitedLine, what).toBeUndefined();
  expect(v.engine.idle, what).toBe(true);
  expect(v.view.shown?.mode, what).toBe("normal");
  expect(v.view.inputEditable, what).toBe(false);
  for (const c of v.view.shown?.set.cursors ?? []) {
    expect(c.anchor, what).toEqual(c.head);
  }
}

describe("modes stay consistent", () => {
  /** Every way of being "in the middle of something". */
  const pendings = [
    "d",
    "2d",
    '"a',
    '"',
    "c",
    "g",
    "f",
    "r",
    "q",
    ":",
    "/",
    "v",
    "V",
    "vj",
    "d/",
    "di",
    "vi",
    "i",
    "A",
    "o",
    "cw",
    "ifoo",
  ];

  it("Esc from any state ends in plain normal mode", () => {
    for (const keys of pendings) {
      const v = vim("ab|c\ndef").keys(keys).keys("<Esc>");
      if (v.mode !== "normal" || v.engine.pending) v.keys("<Esc>");
      plainNormal(v, keys);
      // and the next command is a plain normal-mode command
      v.keys("l");
      expect(v.mode, keys).toBe("normal");
    }
  });

  it("Esc mashed any number of times is plain normal mode, from every state", () => {
    for (const keys of pendings) {
      const v = vim("ab|c\ndef").keys(keys);
      for (let i = 0; i < 7; i++) v.keys("<Esc>");
      plainNormal(v, keys);
      const before = v.notation();
      const version = v.buffer.getVersionId();
      v.keys("<Esc>");
      expect(v.notation(), `${keys}: Esc in normal mode moved or edited`).toBe(
        before,
      );
      expect(v.buffer.getVersionId()).toBe(version);
    }
  });

  it("<C-[> and <C-c> are <Esc>", () => {
    vim("a|bc").keys("i<C-[>").isMode("normal").is("|abc");
    vim("a|bc").keys("2d<C-c>").isMode("normal");
    expect(vim("a|bc").keys("2d<C-c>").engine.pending).toBe(false);
  });

  it("a command that throws half way leaves normal mode, no pending command, a closed change", () => {
    for (const keys of ["dw", "x", "rz", "cw", "vjd", "Vd", "ifoo"]) {
      const v = vim("|abc def\nghi");
      const close = vi.spyOn(v.buffer, "pushStackElement");
      vi.spyOn(v.buffer, "pushEditOperations").mockImplementation(() => {
        throw new Error("model is gone");
      });
      vi.spyOn(v.view.insert, "type").mockImplementation(() => {
        throw new Error("model is gone");
      });
      expect(() => v.keys(keys), keys).toThrow("model is gone");
      plainNormal(v, keys);
      expect(close, `${keys}: change left open`).toHaveBeenCalled();
      expect(v.engine.message?.text, keys).toContain("model is gone");
      expect(v.engine.message?.error, keys).toBe(true);
      expect(v.engine.lastFailed, keys).toBe(true);
    }
  });

  it("a command that throws in visual mode takes the selection off the screen", () => {
    const v = vim("|abc def");
    v.keys("vl");
    expect(v.mode).toBe("visual");
    expect(() => v.keys("<C-t>")).toThrow("the command threw");
    plainNormal(v, "visual throw");
    v.is("a|bc def");
  });

  it("a throwing host during Esc out of insert still lands in normal mode", () => {
    const v = vim("|abc").keys("ixy");
    let fail = true;
    const close = v.buffer.pushStackElement.bind(v.buffer);
    vi.spyOn(v.buffer, "pushStackElement").mockImplementation(() => {
      if (fail) {
        fail = false;
        throw new Error("boom");
      }
      close();
    });
    expect(() => v.keys("<Esc>")).toThrow("boom");
    plainNormal(v, "Esc");
    v.is("x|yabc");
  });

  it("an error while putting the engine back is not lost either", () => {
    const v = vim("|abc").keys("ixy");
    vi.spyOn(v.buffer, "pushStackElement").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() => v.keys("<Esc>")).toThrow(AggregateError);
    expect(v.mode).toBe("normal");
  });
});

describe("Esc cancels one thing at a time, then does nothing", () => {
  it("a pending command, insert mode, visual mode, the extra cursors", () => {
    const v = vim("|abc\nd‖ef");
    v.keys("<Esc>");
    expect(v.cursors.cursors).toHaveLength(1);
    v.is("abc\nd|ef");

    const w = vim("|abc\nd‖ef");
    w.keys("d<Esc>");
    expect(w.engine.pending).toBe(false);
    expect(w.cursors.cursors).toHaveLength(2);
    w.keys("v<Esc>").isMode("normal");
    expect(w.cursors.cursors).toHaveLength(2);
    w.keys("i").isMode("insert").keys("<Esc>").isMode("normal");
    expect(w.cursors.cursors).toHaveLength(2);
    w.keys("<Esc>");
    expect(w.cursors.cursors).toHaveLength(1);
    w.keys("<Esc>").isMode("normal").is("abc\n|def");
  });

  it("leaving insert mode puts the cursor one grapheme left, as Vim", () => {
    vim("a|bc").keys("i<Esc>").is("|abc");
    vim("|abc").keys("i<Esc>").is("|abc");
    vim("|abc").keys("ixy<Esc>").is("x|yabc");
    vim("|a\n|b").keys("iz<Esc>").is("‖za\n|zb");
  });
});

describe("the engine loop", () => {
  it("an IME commit a key waits for in insert mode is that key's alone", () => {
    harness("|abc").keys("i<C-r>").commit("あ").is("|abc");
  });

  it("an IME commit is a character argument, and dropped otherwise", () => {
    vim("|abc").keys("r").commit("あい").is("|あbc");
    const v = vim("|abc").keys("2d").commit("あ");
    expect(v.engine.pending).toBe(false);
    v.is("|abc");
    vim("|abc").commit("あ").is("|abc");
  });

  it("the cursors the view reports are clamped, and a drag is visual mode", () => {
    const v = vim("|abc\ndef");
    v.engine.handleViewCursors({
      cursors: [
        {
          head: { lineNumber: 1, column: 4 },
          anchor: { lineNumber: 1, column: 4 },
        },
      ],
      primary: 0,
    });
    v.isMode("normal").is("ab|c\ndef");
    v.engine.handleViewCursors({
      cursors: [
        {
          head: { lineNumber: 2, column: 2 },
          anchor: { lineNumber: 1, column: 1 },
        },
      ],
      primary: 0,
    });
    v.isMode("visual").is("[abc\nd|e]f");
    v.engine.handleViewCursors({
      cursors: [
        {
          head: { lineNumber: 2, column: 1 },
          anchor: { lineNumber: 2, column: 1 },
        },
      ],
      primary: 0,
    });
    v.isMode("normal").is("abc\n|def");
  });

  it("an unknown key cancels and fails", () => {
    const v = vim("a|bc").keys("2dz");
    expect(v.engine.pending).toBe(false);
    expect(v.engine.lastFailed).toBe(true);
    v.is("a|bc");
  });

  it("the harness types the command line", () => {
    const seen: string[] = [];
    const v = harness("|abc", {
      keymap,
      execute: (command, core) => {
        if (command.kind === "action" && command.line !== undefined)
          seen.push(command.line);
        return execute(command, core);
      },
    });
    v.keys(":12<BS>3<CR>");
    expect(seen).toEqual(["13"]);
    v.keys(":<BS>");
    expect(v.engine.awaitedLine).toBeUndefined();
    v.keys(":x<Esc>");
    expect(seen).toEqual(["13"]);
  });
});
