/**
 * What is typed at a file still being read, told apart (`unread.ts`): which
 * keys and lines run at once, and that the registry says it of itself.
 */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "./builtins";
import { parseKeys } from "./keys";
import type { EditorBinding } from "../../model/keybindings";
import { vim } from "./vim.testKit";
import { UnreadReader } from "./unread";

const registry = builtinRegistry("mac");

const bound = (keys: string, command: string, ...args: string[]) =>
  ({
    keys: parseKeys(keys),
    place: "normal",
    command,
    args,
    source: ["keybindings", 0],
  }) satisfies EditorBinding;

/** A reader with the person's bindings `person`. */
function reader(...person: EditorBinding[]): UnreadReader {
  const { keymap, problems } = registry.withBindings(person, []);
  expect(problems).toEqual([]);
  return new UnreadReader({
    registry,
    keymap,
    option: (name) => registry.option(name)?.default,
    devhubLine: (line) => line.startsWith("add_workspace"),
  });
}

/** What each key of `keys` runs at once (how many of the keys typed last). */
const read = (keys: string, r = reader()) =>
  parseKeys(keys).map((key) => r.key(key));

describe("a key typed at a file being read", () => {
  it.each([
    ["the next buffer", "]b", [0, 2]],
    ["with a count", "3]b", [0, 0, 3]],
    ["the buffer before", "<C-^>", [1]],
    ["a picker", "<D-e>", [1]],
    ["the command line", ":", [1]],
    ["a search's line", "/", [1]],
    ["a search's line after an operator", "d/", [0, 2]],
    ["ZQ", "ZQ", [0, 2]],
  ])("runs at once: %s", (_what, keys, ran) => {
    expect(read(keys)).toEqual(ran);
  });

  it.each(["j", "3dw", "dd", "x", "p", "gd", "ZZ", "<C-o>", "viwd", "qa"])(
    "waits when it is on the text: %s",
    (keys) => {
      expect(read(keys).every((n) => n === 0)).toBe(true);
    },
  );

  it("is a command again after what waits", () => {
    expect(read("jdd]b:")).toEqual([0, 0, 0, 0, 2, 1]);
  });

  it.each(["i", "A", "o", "R", "cw", "cc", "C", "s"])(
    "is text once %s started an insert, until <Esc>",
    (keys) => {
      const r = reader();
      read(keys, r);
      expect(read(":q]b", r)).toEqual([0, 0, 0, 0]);
      expect(r.inserting).toBe(true);
      read("<Esc>", r);
      expect(read(":", r)).toEqual([1]);
    },
  );

  it("is forgotten when another file is typed at", () => {
    const r = reader();
    read("i", r);
    r.reset();
    expect(read(":", r)).toEqual([1]);
    read("]", r);
    r.commit();
    expect(read("b", r)).toEqual([0]);
  });

  it("runs a binding of the person's when all of it is apart from the text", () => {
    expect(read("<F5>", reader(bound("<F5>", "add_workspace")))).toEqual([1]);
    expect(read("<F5>", reader(bound("<F5>", "keys", ":bn<CR>")))).toEqual([1]);
    expect(
      read("<F5>", reader(bound("<F5>", "keys", "]b<Cmd>add_workspace<CR>"))),
    ).toEqual([1]);
    expect(read("<F5>", reader(bound("<F5>", "action:windowLeft")))).toEqual([
      1,
    ]);
    for (const keys of [":w<CR>", "dd]b", "/bn<CR>", ":bn", "]"])
      expect(read("<F5>", reader(bound("<F5>", "keys", keys)))).toEqual([0]);
  });
});

describe("a line submitted at a file being read", () => {
  it.each([
    "q",
    "q!",
    "qa",
    "e other.txt",
    "b 2",
    "3b",
    "bd",
    "sp",
    "tabnew",
    "ls | bn",
    "add_workspace x",
    "action:windowLeft",
    "",
    // Refused, whatever the text is.
    "nosuchcommand",
    "q extra",
  ])("runs at once: %s", (line) => {
    expect(reader().line(":", line)).toBe(true);
  });

  it.each([
    "w",
    "wq",
    "x",
    "s/a/b/",
    "%d",
    "5",
    "r other.txt",
    "set editor.wrap!",
    "e other.txt | 5",
    "action:insertBefore",
    "alias:guiPaste",
  ])("waits when it is on the text: %s", (line) => {
    expect(reader().line(":", line)).toBe(false);
  });

  it("is never apart for a search", () => {
    expect(reader().line("/", "q")).toBe(false);
  });
});

describe("the registry's own word", () => {
  it("names every command of normal mode that starts an insert", () => {
    const started: string[] = [];
    const said: string[] = [];
    for (const entry of registry.entries) {
      if (entry.kind !== "action" && entry.kind !== "operator") continue;
      if (entry.modes?.includes("normal") === false) continue;
      if (entry.kind === "action" && entry.apart === true) continue;
      if (entry.inserts === true) said.push(entry.id);
      // On a key of its own: a command may have none by default.
      const key = "<F5>";
      const v = vim("a|b c\nd e", { entries: [{ ...entry, keys: [key] }] });
      try {
        v.keys(entry.kind === "operator" ? `${key}w` : key);
      } catch {
        // It needs what this harness has none of (a language server, a tag).
      }
      if (v.mode === "insert" || v.mode === "replace") started.push(entry.id);
    }
    expect(said.sort()).toEqual(started.sort());
  });
});
