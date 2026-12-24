import { describe, expect, it } from "vitest";
import { builtinRegistry, entriesOf } from "./builtins";
import type { MotionContext } from "./context";
import { parseKeys, printKeys } from "./keys";
import { RESERVED, type KeymapMode } from "./parser";
import { keyNotation } from "./entryKeys";
import {
  defineAction,
  defineAlias,
  defineHook,
  defineInsertAction,
  defineMotion,
  defineOperator,
  defineOption,
  defineState,
  defineTextObject,
  Registry,
  type Entry,
  type When,
} from "./registry";
import { vim } from "./vim.testKit";
import { viewRegistry } from "./view/mode";
import { PLATFORMS, type Platform } from "../../model/keyNotation";
import { VIM_WINDOW_ENTRIES } from "./windowKeys.testKit";
import type { Cursor, Pos } from "./types";

/** A registry of `entries` alone, its keymap the Mac's. */
const registryOf = (entries: readonly Entry[]) => new Registry(entries, "mac");

/** A motion of this file's own: to the next `;` on the line. */
const nextSemicolon = defineMotion({
  id: "test.nextSemicolon",
  keys: ["<F5>"],
  type: "inclusive",
  run(ctx: MotionContext, cursor: Cursor, count: number): Pos | undefined {
    const text = ctx.buffer.getLineContent(cursor.head.lineNumber);
    let at = cursor.head.column - 1;
    for (let i = 0; i < count; i++) {
      at = text.indexOf(";", at + 1);
      if (at < 0) return undefined;
    }
    return { lineNumber: cursor.head.lineNumber, column: at + 1 };
  },
});

/** One source, or two on one option's two values (`when`). */
function sharesOnlyByWhen(b: {
  sources: readonly string[];
  whens: readonly (When | undefined)[];
}): boolean {
  if (b.sources.length === 1) return true;
  const [x, y] = b.whens;
  return (
    b.sources.length === 2 &&
    x !== undefined &&
    y !== undefined &&
    x.option === y.option &&
    x.is !== y.is
  );
}

const MODES: readonly KeymapMode[] = [
  "normal",
  "visual",
  "operator",
  "textObject",
  "insert",
  "replace",
];

describe("the built-in keymap on each platform", () => {
  it("is made, and a view's, for every platform", () => {
    for (const platform of PLATFORMS) {
      const registry = builtinRegistry(platform);
      expect(registry.platform).toBe(platform);
      expect(viewRegistry(registry, []).platform).toBe(platform);
    }
  });

  it("binds a key for some platforms on those alone", () => {
    const on = (platform: Platform, table: string, keys: string) =>
      builtinRegistry(platform)
        .bindings()
        .find((b) => b.table === table && printKeys(b.keys) === keys)
        ?.sources.join(" ");
    expect(on("mac", "insert", "<D-v>")).toBe("insert:guiPasteInsert");
    expect(on("linux", "insert", "<D-v>")).toBeUndefined();
    expect(on("linux", "insert", "<C-v>")).toBe("insert:guiPasteInsert");
    expect(on("windows", "insert", "<C-v>")).toBe("insert:guiPasteInsert");
    expect(on("mac", "insert", "<C-v>")).toBeUndefined();
    // Vim's Control keys stay where they are Vim's.
    expect(on("linux", "normal", "<C-a>")).toBe("action:increment");
    expect(on("linux", "visual", "<C-v>")).toBe("action:visualBlock");
    // An act's own key is on every platform.
    for (const platform of PLATFORMS)
      expect(on(platform, "insert", "<Paste>")).toBe("insert:guiPasteInsert");
  });

  it("binds a key naming its modes in those alone", () => {
    const on = (platform: Platform, table: string, keys: string) =>
      builtinRegistry(platform)
        .bindings()
        .find((b) => b.table === table && printKeys(b.keys) === keys)
        ?.sources.join(" ");
    expect(on("mac", "visual", "<D-s>")).toBe("action:guiWrite");
    expect(on("mac", "normal", "<D-s>")).toBe("action:pickResume");
    expect(on("mac", "visual", "<D-f>")).toBe("alias:guiSearch");
    expect(on("mac", "normal", "<D-f>")).toBe("action:pickGrep");
    expect(on("linux", "normal", "<C-S-f>")).toBe("action:pickGrep");
    expect(on("linux", "normal", "<C-s>")).toBe("action:guiWrite");
  });

  it("refuses a key in a mode its entry has not, on every platform", () => {
    const bad = defineMotion({
      id: "test.badMode",
      keys: [{ keys: "<F9>", in: ["insert"], on: ["windows"] }],
      type: "exclusive",
      run: (_ctx, c) => c.head,
    });
    expect(() => new Registry([bad], "mac")).toThrow(/not a mode/u);
  });

  it("checks a key for another platform all the same", () => {
    const bad = defineMotion({
      id: "test.bad",
      keys: [{ keys: "<C-W>", on: ["windows"] }],
      type: "exclusive",
      run: (_ctx, c) => c.head,
    });
    expect(() => new Registry([bad], "mac")).toThrow(/canonical/u);
  });
});

describe("the built-in keymap", () => {
  const bindings = builtinRegistry("mac").bindings();

  it("never has two entries on one key in one table, but for a pair on one option's two values", () => {
    for (const b of bindings) {
      expect(
        sharesOnlyByWhen(b),
        `${b.table} ${printKeys(b.keys)}: ${b.sources.join(" and ")}`,
      ).toBe(true);
    }
  });

  it("tells an option's two values from a real clash", () => {
    const opt = defineOption<boolean>({ setting: "editor.ignore_case" });
    const base = { table: "normal", keys: ["~"] };
    const on = { option: opt, is: true };
    const off = { option: opt, is: false };
    expect(
      sharesOnlyByWhen({ ...base, sources: ["a", "b"], whens: [off, on] }),
    ).toBe(true);
    expect(
      sharesOnlyByWhen({ ...base, sources: ["a", "b"], whens: [on, on] }),
    ).toBe(false);
    expect(
      sharesOnlyByWhen({
        ...base,
        sources: ["a", "b"],
        whens: [on, undefined],
      }),
    ).toBe(false);
  });

  it("is prefix-free in every mode, the waiting operator's own table included", () => {
    const tables = new Map<string, string[]>();
    for (const b of bindings) {
      const list = tables.get(b.table) ?? [];
      list.push(b.keys.join("\u0000"));
      tables.set(b.table, list);
    }
    const base = tables.get("operator") ?? [];
    const clashes: string[] = [];
    for (const [table, keys] of tables) {
      // after an operator, its own table and the motions are one keymap,
      // its own keys first
      const all = table.startsWith("operator:") ? [...keys, ...base] : keys;
      const bound = new Set(all);
      // A key that is a proper prefix of another: one of the other's own
      // proper prefixes, so each key's prefixes are looked up once.
      for (const key of all) {
        const parts = key.split("\u0000");
        for (let i = 1; i < parts.length; i++) {
          const prefix = parts.slice(0, i).join("\u0000");
          if (bound.has(prefix)) {
            clashes.push(
              `${table}: ${printKeys(parts.slice(0, i))} is a prefix of ${printKeys(parts)}`,
            );
          }
        }
      }
    }
    expect(clashes).toEqual([]);
  });

  it("claims none of the grammar's keys", () => {
    for (const b of bindings) {
      const mode = (b.table.startsWith("operator:") ? undefined : b.table) as
        | KeymapMode
        | undefined;
      if (mode)
        expect(RESERVED[mode], `${b.table} ${printKeys(b.keys)}`).not.toContain(
          b.keys[0],
        );
    }
    expect(MODES.every((m) => RESERVED[m] !== undefined)).toBe(true);
  });

  it("has h, l and d in normal mode", () => {
    const has = (table: string, keys: string) =>
      bindings.some((b) => b.table === table && printKeys(b.keys) === keys);
    expect(has("normal", "h") && has("normal", "l") && has("normal", "d")).toBe(
      true,
    );
    expect(has("normal", "x") && has("visual", "x") && has("normal", ":")).toBe(
      true,
    );
    expect(has("textObject", "w") && has("operator:delete", "d")).toBe(true);
  });
});

describe("the built-in ex commands", () => {
  it("each says what it does, one line: the completion menu's details have it", () => {
    const untitled = builtinRegistry("mac")
      .exCommands()
      .filter(
        (entry) =>
          typeof entry.title !== "string" || !/^\S[^\n]*\S$/u.test(entry.title),
      )
      .map((entry) => entry.name);
    expect(untitled).toEqual([]);
  });
});

describe("the registry checks what it is given", () => {
  const motion = (id: string, keys: string[]) =>
    defineMotion({ id, keys, type: "exclusive", run: (_ctx, c) => c.head });
  const action = (
    id: string,
    keys: string[],
    modes?: ("normal" | "visual")[],
  ) =>
    defineAction({
      title: "テスト",
      english: "Test",
      id,
      keys,
      modes,
      run: () => undefined,
    });
  const operator = (id: string, keys: string[]) =>
    defineOperator({ id, keys, run: () => undefined });

  it("two entries on one key", () => {
    expect(() => registryOf([motion("a", ["q"]), action("b", ["q"])])).toThrow(
      /motion:a and action:b both claim q in normal mode/u,
    );
  });

  it("a key that is a prefix of another", () => {
    expect(() => registryOf([motion("a", ["g"]), motion("b", ["gg"])])).toThrow(
      /prefix/u,
    );
  });

  it("a key not in the canonical form", () => {
    expect(() => registryOf([motion("a", ["<C-W>"])])).toThrow(/canonical/u);
    expect(() => registryOf([motion("a", [" "])])).toThrow(/canonical/u);
    expect(() => registryOf([motion("a", [""])])).toThrow(/canonical/u);
  });

  it("a key of the grammar's", () => {
    expect(() => registryOf([motion("a", ["5"])])).toThrow(/grammar's own/u);
    expect(() => registryOf([motion("a", ['"x'])])).toThrow(/grammar's own/u);
    expect(() => registryOf([motion("a", ["i"])])).toThrow(
      /grammar's own in visual/u,
    );
    // 0 is a motion's key
    expect(() => registryOf([motion("a", ["0"])])).not.toThrow();
  });

  it("an action repeatable in visual mode (a visual change . repeats is an operator)", () => {
    expect(() =>
      registryOf([
        defineAction({
          title: "テスト",
          english: "Test",
          id: "a",
          keys: ["q"],
          modes: ["normal", "visual"],
          repeatable: true,
          run: () => undefined,
        }),
      ]),
    ).toThrow(/repeatable in visual mode/u);
  });

  it("a plain character in insert mode", () => {
    expect(() =>
      registryOf([
        defineInsertAction({ id: "a", keys: ["x"], run: () => undefined }),
      ]),
    ).toThrow(/plain characters are <Char>'s/u);
  });

  it("two entries with one id, or one setting twice", () => {
    expect(() => registryOf([motion("a", ["q"]), motion("a", ["Q"])])).toThrow(
      /two motion entries named "a"/u,
    );
    const opt = () => defineOption<boolean>({ setting: "editor.wrap" });
    expect(() => registryOf([opt(), opt()])).toThrow(
      /two option entries named "editor.wrap"/u,
    );
  });

  it("lets two entries share a key while an option is on and off", () => {
    const tildeop = defineOption<boolean>({ setting: "editor.tilde_operator" });
    const registry = registryOf([
      tildeop,
      defineAction({
        title: "テスト",
        english: "Test",
        id: "toggle",
        keys: ["~"],
        when: { option: tildeop, is: false },
        run: () => undefined,
      }),
      defineOperator({
        id: "toggleOp",
        keys: ["~"],
        when: { option: tildeop, is: true },
        run: () => undefined,
      }),
    ]);
    const lookup = (on: boolean) =>
      registry.keymap.lookup("normal", ["~"], {
        recording: false,
        option: () => on,
      });
    expect(lookup(false)).toMatchObject({
      binding: { kind: "action", id: "toggle" },
    });
    expect(lookup(true)).toMatchObject({
      binding: { kind: "operator", id: "toggleOp" },
    });
    // but not two entries both on while the option is on
    expect(() =>
      registryOf([
        tildeop,
        defineAction({
          title: "テスト",
          english: "Test",
          id: "a",
          keys: ["~"],
          when: { option: tildeop, is: true },
          run: () => undefined,
        }),
        defineAction({
          title: "テスト",
          english: "Test",
          id: "b",
          keys: ["~"],
          when: { option: tildeop, is: true },
          run: () => undefined,
        }),
      ]),
    ).toThrow(/both claim/u);
  });

  it("continues an operator's keys, and looks its own keys up before the motions", () => {
    const registry = registryOf([
      operator("format", ["gw"]),
      motion("word", ["w"]),
      motion("top", ["gg"]),
      operator("yank", ["y"]),
      defineOperator({
        id: "surround",
        keys: ["ys"],
        modes: ["normal"],
        run: () => undefined,
      }),
      defineAction({
        title: "テスト",
        english: "Test",
        id: "deleteSurround",
        keys: ["ds"],
        chars: 1,
        run: () => undefined,
      }),
      operator("delete", ["d"]),
    ]);
    const after = (operatorId: string, keys: string) =>
      registry.keymap.lookup("operator", parseKeys(keys), {
        operator: operatorId,
        recording: false,
        option: () => undefined,
      });
    expect(after("format", "w")).toMatchObject({
      binding: { kind: "operatorLine" },
    }); // gww
    expect(after("format", "gw")).toMatchObject({
      binding: { kind: "operatorLine" },
    }); // gwgw
    expect(after("format", "gg")).toMatchObject({
      binding: { kind: "motion", id: "top" },
    }); // gwgg
    expect(after("yank", "s")).toMatchObject({
      binding: { kind: "operator", id: "surround" },
    }); // ys
    expect(after("surround", "s")).toMatchObject({
      binding: { kind: "operatorLine" },
    }); // yss
    expect(after("delete", "s")).toMatchObject({
      binding: { kind: "action", id: "deleteSurround", chars: 1 },
    }); // ds
    expect(after("delete", "w")).toMatchObject({
      binding: { kind: "motion", id: "word" },
    }); // dw
  });

  it("a feature file must export entries, and only entries, state and functions", () => {
    const fine = {
      a: action("a", ["q"]),
      helper: () => 1,
      state: defineState({ id: "s", scope: "engine", init: () => 0 }),
    };
    expect(entriesOf({ "./actions/a.ts": fine })).toHaveLength(1);
    expect(() => entriesOf({ "./actions/a.ts": { helper: () => 1 } })).toThrow(
      /exports no entry/u,
    );
    expect(() =>
      entriesOf({
        "./actions/a.ts": { a: action("a", ["q"]), table: { x: 1 } },
      }),
    ).toThrow(/exports table, which is no entry/u);
  });
});

describe("a motion registered from a new file", () => {
  const v = (text: string) => vim(text, { entries: [nextSemicolon] });

  it("moves, with a count, at every cursor", () => {
    v("|a;b;c").keys("<F5>").is("a|;b;c");
    v("|a;b;c").keys("2<F5>").is("a;b|;c");
    v("|a;b\n|c;d").keys("<F5>").is("a‖;b\nc|;d");
    // it fails at a cursor with no `;`, which stays; at every cursor, the command fails
    const none = v("|ab\n|c;d").keys("<F5>");
    none.is("‖ab\nc|;d");
    expect(none.engine.lastFailed).toBe(false);
    expect(v("|abc").keys("<F5>").engine.lastFailed).toBe(true);
  });

  it("composes with d and counts in either place", () => {
    v("|a;b;c").keys("d<F5>").is("|b;c");
    v("|a;b;c").keys("2d<F5>").is("|c");
    v("|a;b;c").keys("d2<F5>").is("|c");
    v("|a;b\nc|;d;").keys("d<F5>").is("‖b\n|c");
    // forced exclusive
    v("|a;b;c").keys("dv<F5>").is("|;b;c");
  });

  it("composes with visual mode", () => {
    v("[|a]b;c").keys("<F5>").isMode("visual").is("[ab|;]c");
    v("[|a]b;c").keys("<F5>d").isMode("normal").is("|c");
  });
});

describe("the samples", () => {
  it("h and l stay on the line, over graphemes", () => {
    vim("a|bc").keys("l").is("ab|c");
    vim("ab|c").keys("l").is("ab|c");
    vim("a|bc").keys("3h").is("|abc");
    vim("|a👍🏽b").keys("l").is("a|👍🏽b");
    vim("|a👍🏽b").keys("2l").is("a👍🏽|b");
    expect(vim("|abc").keys("h").engine.lastFailed).toBe(true);
  });

  it("x is dl, a count deletes more, at every cursor", () => {
    vim("a|bcd").keys("x").is("a|cd");
    vim("a|bcd").keys("2x").is("a|d");
    vim("ab|c").keys("x").is("a|b");
    vim("a|bcd").keys("9x").is("|a");
    vim("|ab\n|cd\n|ef").keys("x").is("‖b\n|d\n|f");
    vim("[a|b]cd").keys("x").isMode("normal").is("|cd");
  });

  it("d with a text object, and dd, at every cursor", () => {
    vim("foo b|ar baz").keys("diw").is("foo | baz");
    vim("foo b|ar baz").keys("d3iw").is("foo| ");
    vim("|foo bar\n|baz qux").keys("diw").is("‖ bar\n| qux");
    vim("|a\nb\nc").keys("dd").is("|b\nc");
    vim("a\nb\n|c").keys("dd").is("a\n|b");
    vim("|a\nb\nc").keys("5dd").is("|");
    // two cursors whose lines overlap are one target
    vim("|a\n|b\nc\nd").keys("2dd").is("|d");
    // the column is kept ('nostartofline')
    vim("ab|c\ndef").keys("dd").is("de|f");
    const on = { options: { "editor.start_of_line": true } };
    vim("ab|c\n  def", on).keys("dd").is("  |def");
    vim("  abc\nde|f", on).keys("dd").is("  |abc");
  });

  it(":{n} goes to the line, keeping the column, with one cursor", () => {
    vim("|a\nb\nc").keys(":2<CR>").is("a\n|b\nc");
    vim("a|b\ncd\nef").keys(":$<CR>").is("ab\ncd\ne|f");
    vim("|a\nb\n|c").keys(":2<CR>").is("a\n|b\nc");
    // past the end it is the last line (Vim's); before the start, E16
    vim("|a\nb").keys(":9<CR>").is("a\n|b");
    const far = vim("|a\nb").keys(":-5<CR>");
    far.is("|a\nb");
    expect(far.engine.message).toEqual({
      text: "E16: 範囲が正しくありません",
      error: true,
    });
    const unknown = vim("|a").keys(":frob<CR>");
    expect(unknown.engine.message).toEqual({
      text: "E492: frob というコマンドはありません",
      error: true,
    });
    expect(unknown.engine.lastFailed).toBe(true);
  });

  it("the indent options are the buffer's", () => {
    const v = vim("|a", {
      options: { "editor.indent_width": 2, "editor.insert_spaces": false },
    });
    expect(v.buffer.getOptions()).toMatchObject({
      tabSize: 4,
      indentSize: 2,
      insertSpaces: false,
    });
    expect(v.option("editor.tab_width")).toBe(4);
    expect(() => vim("|a", { options: { "editor.tab_width": 0 } })).toThrow(
      /1 未満です/u,
    );
  });
});

describe("aliases, hooks and state", () => {
  it("an alias keeps the count and the register", () => {
    const seen: (string | undefined)[] = [];
    const spy = defineOperator({
      id: "delete",
      keys: ["d"],
      run(ctx, targets) {
        seen.push(ctx.register, String(ctx.count), targets[0].type);
      },
    });
    vim("|abc", { entries: [spy] }).keys('"a2x');
    expect(seen).toEqual(["a", "2", "char"]);
  });

  it("an alias that does not complete a command is a mistake", () => {
    const bad = defineAlias({
      title: "テスト",
      english: "Test",
      id: "bad",
      keys: ["<F6>"],
      to: "d",
    });
    expect(() => vim("|abc", { entries: [bad] }).keys("<F6>x")).not.toThrow();
    // `<F6>` waits for d's motion, as `d` would
    vim("|abc", { entries: [bad] })
      .keys("<F6>l")
      .is("|bc");
  });

  it("hooks hear jumps, mode changes and every change of the text", () => {
    const heard: string[] = [];
    const hooks = [
      defineHook({
        id: "test.jump",
        on: "jump",
        run: (_ctx, e) =>
          void heard.push(`jump from ${String(e.from.lineNumber)}`),
      }),
      defineHook({
        id: "test.mode",
        on: "mode",
        run: (_ctx, e) => void heard.push(`${e.from}→${e.to}`),
      }),
      defineHook({
        id: "test.text",
        on: "bufferChange",
        run: (_ctx, e) => void heard.push(`text ${String(e.changes.length)}`),
      }),
    ];
    vim("|a\nb\nc", { entries: hooks }).keys(":3<CR>").keys("x");
    vim("[a|b]c", { entries: hooks }).keys("<Esc>");
    expect(heard).toEqual(["jump from 1", "text 1", "visual→normal"]);
  });

  it("state is kept per engine (or buffer), between commands", () => {
    const counter = defineState({
      id: "test.counter",
      scope: "engine",
      init: () => 0,
    });
    const bump = defineAction({
      title: "テスト",
      english: "Test",
      id: "test.bump",
      keys: ["<F7>"],
      run(ctx) {
        ctx.set(counter, ctx.get(counter) + 1);
        ctx.message(String(ctx.get(counter)));
      },
    });
    const v = vim("|a", { entries: [bump] }).keys("<F7><F7><F7>");
    expect(v.engine.message?.text).toBe("3");
    expect(
      vim("|a", { entries: [bump] }).keys("<F7>").engine.message?.text,
    ).toBe("1");
  });

  it("a text object in visual mode sets the selection, and a linewise one the mode", () => {
    const para = defineTextObject({
      id: "test.lines",
      keys: ["<F8>"],
      run: (_ctx, c) => ({
        type: "line",
        startLine: c.head.lineNumber,
        endLine: c.head.lineNumber + 1,
      }),
    });
    vim("foo b[|a]r baz").keys("iw").isMode("visual").is("foo [ba|r] baz");
    const v = vim("[|a]\nb\nc", { entries: [para] }).keys("i<F8>");
    v.isMode("visualLine");
  });
});

describe('the keys that act on DevHub\'s UI (docs/keybindings.md, "The prefix")', () => {
  it("are under the prefix: the Editor binds no <C-w> key and no gt or gT of its own", () => {
    // Insert mode's `<C-w>` deletes a word: text, not DevHub's UI.
    const taken = builtinRegistry("mac").entries.flatMap((entry) =>
      "keys" in entry && entry.kind !== "insert"
        ? entry.keys
            .map(keyNotation)
            .filter((keys) => {
              const first = printKeys(parseKeys(keys).slice(0, 1));
              return first === "<C-w>" || keys === "gt" || keys === "gT";
            })
            .map((keys) => `${entry.id} ${keys}`)
        : [],
    );
    expect(taken).toEqual([]);
  });

  it("stay entries a person can bind: the window actions, each with no key", () => {
    const registry = builtinRegistry("mac");
    for (const entry of VIM_WINDOW_ENTRIES) {
      if (entry.kind !== "action") throw new Error("a window key's entry");
      const builtin = registry.entries.find(
        (one) => one.kind === "action" && one.id === entry.id,
      );
      expect(builtin, entry.id).toBeDefined();
      expect(builtin && "keys" in builtin ? builtin.keys : undefined).toEqual(
        [],
      );
    }
  });
});
