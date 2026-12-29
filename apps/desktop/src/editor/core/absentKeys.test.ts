import { describe, expect, it } from "vitest";
import { everyAbsentKey } from "./absentKeys";
import { builtinRegistry } from "./builtins";
import { vim } from "./vim.testKit";
import { parseKeys, printKeys } from "./keys";
import { COMMANDS as DEVHUB_COMMANDS } from "../../model/commands";

describe("Neovim's keys DevHub does not have", () => {
  it("are none of DevHub's, whole or as the start of one, on any platform", () => {
    const context = { recording: false, option: () => undefined };
    for (const platform of ["mac", "windows", "linux"] as const) {
      const registry = builtinRegistry(platform);
      for (const mode of ["normal", "visual"] as const)
        for (const { keys } of everyAbsentKey())
          for (let n = 1; n <= keys.length; n++) {
            const found = registry.keymap.lookup(
              mode,
              keys.slice(0, n),
              context,
            );
            // The first keys may begin a key of DevHub's; the whole is none.
            if (n < keys.length) expect(found.kind).not.toBe("binding");
            else
              expect([platform, mode, printKeys(keys), found.kind]).toEqual([
                platform,
                mode,
                printKeys(keys),
                "none",
              ]);
          }
    }
  });

  it("send the hand to keys DevHub has", () => {
    const context = { recording: false, option: () => undefined };
    const { keymap } = builtinRegistry("mac");
    const absent = new Set(
      everyAbsentKey().flatMap(({ keys }) =>
        keys.map((_, at) => printKeys(keys.slice(0, at + 1))),
      ),
    );
    const commands = DEVHUB_COMMANDS.flatMap((one) => one.defaultKeys).map(
      (one) => (typeof one === "string" ? one : one.keys),
    );
    // Words, and what is typed on the command line.
    const NO_KEYS = ["quickfix", "commands.ts", "Ex", "1", ":e", ":%!sort"];
    const sent = new Set(
      everyAbsentKey().flatMap(({ say }) =>
        [...say.matchAll(/[!-~]+/gu)].map(([one]) => one),
      ),
    );
    const lost = [...sent].filter((one) => {
      if (NO_KEYS.includes(one)) return false;
      if (one.startsWith("<D-q>"))
        return !commands.some((keys) => keys.startsWith(one));
      const keys = parseKeys(one);
      if (absent.has(printKeys(keys))) return false;
      return (["normal", "visual"] as const).every(
        (mode) => keymap.lookup(mode, keys, context).kind === "none",
      );
    });
    expect(lost).toEqual([]);
  });

  it("say so once, and what to do instead; a key nobody knows says nothing", () => {
    const v = vim("|one two");
    v.keys("zF");
    expect(v.engine.message?.text).toMatch(/手動の折りたたみはありません.*za/u);
    expect(v.engine.lastFailed).toBe(true);
    const said = v.engine.message;
    v.keys("zd");
    v.keys("zq");
    // The same one still: neither said a thing.
    expect(v.engine.message).toBe(said);
  });

  it("take their second key: it is no command of its own", () => {
    const v = vim("|one two");
    v.keys("<C-w>s");
    expect(v.engine.message?.text).toMatch(/ペーンとタブのキーは/u);
    expect(v.notation()).toBe("|one two");
    expect(v.engine.mode).toBe("normal");
    v.keys("<C-w>d");
    expect(v.engine.message?.text).toMatch(/診断.*gd/u);
  });

  it("take what they take in Neovim, and leave the text and the mode as they were", () => {
    const text = "one (t|wo) three\nfour\nfive";
    const motions = ["ap", "i(", "w", "3j", "fe", "/four<CR>", "G", "v2w"];
    const after = (keys: string, takes: string | undefined) => {
      const own = keys === "!" ? "!!" : keys + keys;
      switch (takes) {
        case "motion":
          return [own, ...motions.map((motion) => keys + motion)];
        case "filter":
          return [own, ...motions.map((motion) => keys + motion)].map(
            (one) => `${one}sort -x<BS>u ip dd<CR>`,
          );
        case "mark":
          return [`${keys}a`, `${keys}x`];
        default:
          return [keys, `3${keys}`, `"a${keys}`];
      }
    };
    for (const { keys, takes } of everyAbsentKey()) {
      for (const typed of after(printKeys(keys), takes)) {
        const v = vim(text);
        v.keys(typed);
        expect([typed, v.notation(), v.engine.mode, v.engine.pending]).toEqual([
          typed,
          text,
          "normal",
          false,
        ]);
        expect([typed, v.engine.message?.text]).toEqual([
          typed,
          expect.stringMatching(/./u),
        ]);
      }
      // In visual mode the selection is the motion.
      const v = vim(text);
      v.keys("v");
      const selected = v.notation();
      const rest =
        takes === "filter" ? "sort<CR>" : takes === "mark" ? "a" : "";
      v.keys(printKeys(keys) + rest);
      expect([printKeys(keys), v.notation(), v.engine.mode]).toEqual([
        printKeys(keys),
        selected,
        "visual",
      ]);
      expect(v.engine.message?.text, printKeys(keys)).toMatch(/./u);
    }
  });

  it("say so when what they take is given up, or is none", () => {
    for (const typed of [
      "zf<Esc>",
      "zfX",
      "zf/ab<Esc>",
      "!ipso<Esc>",
      "g'<Esc>",
    ]) {
      const v = vim("one t|wo");
      v.keys(typed);
      expect(v.engine.message?.text, typed).toMatch(/ありません/u);
      expect(v.notation(), typed).toBe("one t|wo");
      v.keys("x");
      expect(v.notation(), typed).toBe("one t|o");
    }
  });
});
