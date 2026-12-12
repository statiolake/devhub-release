/** Tab completion of the `:` line: where, what, the cycle, the menu. */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "./builtins";
import { defineEx } from "./registry";
import { cmdlineKey, openCmdline, type CmdlineEnv } from "./cmdline";
import {
  candidatesAt,
  completer,
  completionSite,
  extensionNeeded,
  listingNeeded,
  menuFor,
  type CompletionHolder,
  type CompletionSource,
} from "./cmdlineComplete";

const registry = builtinRegistry();
const listings: Record<string, { name: string; directory: boolean }[]> = {
  "/ws": [
    { name: "src", directory: true },
    { name: "README.md", directory: false },
    { name: "my file.txt", directory: false },
    { name: ".env", directory: false },
  ],
  "/ws/src": [
    { name: "a.ts", directory: false },
    { name: "ab.ts", directory: false },
  ],
};
const source: CompletionSource = {
  registry,
  names: { root: "/ws", home: "/home/me" },
  buffers: () => [
    { number: 1, name: "src/a.ts" },
    { number: 2, name: "README.md" },
  ],
  listing: (directory) => listings[directory],
  extension: (command, before) =>
    command === "Docker"
      ? before.length === 0
        ? ["logs", "stop"]
        : before[0] === "stop"
          ? ["api", "db"]
          : undefined
      : undefined,
};

function line(shown: string) {
  const caret = shown.indexOf("|");
  const text = shown.replace("|", "");
  let state = {
    ...openCmdline(":", text),
    caret: caret < 0 ? text.length : caret,
  };
  const holder: CompletionHolder = { session: undefined };
  const env: CmdlineEnv = {
    history: () => [],
    register: () => undefined,
    complete: completer(source, holder),
  };
  const self = {
    keys(...keys: string[]) {
      for (const key of keys) state = cmdlineKey(state, key, env).state;
      return self;
    },
    get shown() {
      return `${state.text.slice(0, state.caret)}|${state.text.slice(state.caret)}`;
    },
    get state() {
      return state;
    },
    holder,
  };
  return self;
}

const texts = (shown: string): string[] => {
  const caret = shown.indexOf("|");
  const text = shown.replace("|", "");
  const site = completionSite(text, caret < 0 ? text.length : caret, registry);
  return site ? candidatesAt(site, source).map((c) => c.text) : [];
};

describe("where completion applies", () => {
  it("the name of a command, after a range too", () => {
    expect(completionSite("se", 2, registry)).toMatchObject({
      kind: "command",
      from: 0,
      typed: "se",
    });
    expect(completionSite("%s", 2, registry)).toMatchObject({
      kind: "command",
      from: 1,
    });
    expect(completionSite("w|se", 4, registry)).toMatchObject({
      kind: "command",
      from: 2,
    });
  });

  it("the word of an argument the command completes", () => {
    expect(completionSite("e src/a", 7, registry)).toMatchObject({
      kind: "file",
      from: 2,
      typed: "src/a",
    });
    expect(completionSite("e a\\ b", 6, registry)).toMatchObject({ from: 2 });
    expect(completionSite("e one two", 9, registry)).toMatchObject({
      from: 6,
      typed: "two",
    });
    expect(completionSite("set editor.ig", 13, registry)).toMatchObject({
      kind: "option",
      from: 4,
    });
    expect(completionSite("b re", 4, registry)).toMatchObject({
      kind: "buffer",
    });
  });

  it("nothing for a command with no completion, or past an error", () => {
    expect(completionSite("normal xyz", 10, registry)).toBeUndefined();
    expect(completionSite("zzzz|se", 7, registry)).toBeUndefined();
  });

  it("which listing a file word needs", () => {
    const site = completionSite("e src/a", 7, registry);
    expect(listingNeeded(site, source.names)).toBe("/ws/src");
    expect(
      listingNeeded(completionSite("se", 2, registry), source.names),
    ).toBeUndefined();
  });
});

describe("what is offered", () => {
  it("commands by name, with the short form as the detail", () => {
    const site = completionSite("sp", 2, registry)!;
    const all = candidatesAt(site, source);
    expect(all.map((c) => c.text)).toContain("split");
    expect(all.every((c) => c.kind === "command")).toBe(true);
    expect(all.find((c) => c.text === "split")).toMatchObject({
      match: [0, 2],
    });
  });

  it("settings by key", () => {
    expect(texts("set editor.tab")).toEqual(["editor.tab_width"]);
    expect(texts("set editor.ignore")).toEqual(["editor.ignore_case"]);
    expect(texts("set ignore")).toEqual([]);
    expect(texts("set editor.tab_width")).toEqual(["editor.tab_width"]);
  });

  it("settings that admit the command's scope (:setlanguage, :setwindow)", () => {
    expect(texts("setlanguage editor.ignore")).toEqual([]);
    expect(texts("setlanguage editor.tab")).toEqual(["editor.tab_width"]);
    expect(texts("setla editor.text")).toEqual(["editor.text_width"]);
    expect(texts("setwindow editor.tab")).toEqual([]);
    expect(texts("set editor.ignore")).toEqual(["editor.ignore_case"]);
  });

  it("files of the typed directory: directories end in /, hidden ones need a dot, blanks are escaped", () => {
    expect(texts("e ")).toEqual(["README.md", "my\\ file.txt", "src/"]);
    expect(texts("e s")).toEqual(["src/"]);
    expect(texts("e .")).toEqual([".env"]);
    expect(texts("e src/")).toEqual(["src/a.ts", "src/ab.ts"]);
    expect(texts("e nowhere/")).toEqual([]);
    const site = completionSite("e src/a", 7, registry)!;
    expect(candidatesAt(site, source)[0]).toMatchObject({
      label: "a.ts",
      kind: "file",
      match: [0, 1],
    });
  });

  it("a listing not there yet offers nothing", () => {
    expect(
      candidatesAt({ kind: "file", from: 2, typed: "lib/" }, source),
    ).toEqual([]);
  });

  it("buffers by name, the best match first", () => {
    expect(texts("b a")).toEqual(["src/a.ts", "README.md"]);
    expect(texts("b r")).toEqual(["README.md", "src/a.ts"]);
    expect(texts("b src")).toEqual(["src/a.ts"]);
  });
});

describe("<Tab> and <S-Tab>", () => {
  it("cycle through the matches and back to the line as typed", () => {
    const l = line("e |");
    l.keys("<Tab>");
    expect(l.shown).toBe("e README.md|");
    l.keys("<Tab>");
    expect(l.shown).toBe("e my\\ file.txt|");
    l.keys("<Tab>", "<Tab>");
    expect(l.shown).toBe("e |");
    l.keys("<S-Tab>");
    expect(l.shown).toBe("e src/|");
    l.keys("<S-Tab>");
    expect(l.shown).toBe("e my\\ file.txt|");
  });

  it("keep what follows the caret", () => {
    const l = line("se| nu").keys("<Tab>");
    expect(l.shown.endsWith("| nu")).toBe(true);
    expect(l.state.text.endsWith(" nu")).toBe(true);
  });

  it("a lone directory goes on into its entries", () => {
    const l = line("e s").keys("<Tab>");
    expect(l.shown).toBe("e src/|");
    l.keys("<Tab>");
    expect(l.shown).toBe("e src/a.ts|");
  });

  it("an edit ends the cycle; nothing to complete changes nothing", () => {
    const l = line("e R").keys("<Tab>");
    expect(l.shown).toBe("e README.md|");
    l.keys("x", "<Tab>");
    expect(l.shown).toBe("e README.mdx|");
    expect(line("normal x").keys("<Tab>").shown).toBe("normal x|");
  });

  it("<S-Tab> first takes the last match", () => {
    expect(line("set editor.s").keys("<S-Tab>").shown).toBe(
      "set editor.start_of_line|",
    );
  });
});

describe("the menu", () => {
  const menu = (shown: string) => {
    const l = line(shown);
    return menuFor(l.state, l.holder.session, source);
  };

  it("shows the matches of the word typed, none selected", () => {
    const m = menu("e s");
    expect(m?.candidates.map((c) => c.label)).toEqual(["src/"]);
    expect(m?.selected).toBe(-1);
  });

  it("is not shown for a bare colon, a word not begun or one already complete", () => {
    expect(menu("")).toBeUndefined();
    expect(menu("tabstop")).toBeUndefined();
    expect(menu("set editor.tab_width")).toBeUndefined();
    expect(menu("e zzz")).toBeUndefined();
  });

  it("follows the cycle: the selected match", () => {
    const l = line("e ").keys("<Tab>", "<Tab>");
    const m = menuFor(l.state, l.holder.session, source);
    expect(m?.selected).toBe(1);
    expect(m?.candidates).toHaveLength(3);
  });

  it("completes an extension's subcommands and then its part's words", () => {
    const withDocker = registry.with([
      defineEx({
        name: "Docker",
        args: "raw",
        complete: "extension",
        run() {},
      }),
    ]);
    const at = (shown: string) => {
      const caret = shown.indexOf("|");
      const text = shown.replace("|", "");
      return completionSite(text, caret, withDocker);
    };
    const first = at("Docker st|");
    expect(first).toMatchObject({
      kind: "extension",
      command: "Docker",
      before: [],
      typed: "st",
    });
    expect(extensionNeeded(first)).toEqual({ command: "Docker", before: [] });
    expect(candidatesAt(first!, source).map((c) => c.text)).toEqual(["stop"]);
    const second = at("Docker stop |");
    expect(second).toMatchObject({ before: ["stop"], typed: "" });
    expect(candidatesAt(second!, source).map((c) => c.text)).toEqual([
      "api",
      "db",
    ]);
  });
});
