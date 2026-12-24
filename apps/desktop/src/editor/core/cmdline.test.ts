/** The command line's reducer: what each key does to the line. */

import { describe, expect, it } from "vitest";
import {
  cmdlineKey,
  cmdlineKeyRoute,
  cmdlineTyped,
  openCmdline,
  registerAsLine,
  type CmdlineEnv,
  type CmdlineKind,
  type CmdlineState,
} from "./cmdline";
import { parseKeys } from "./keys";

function env(
  history: Partial<Record<CmdlineKind, readonly string[]>> = {},
  registers: Record<string, string> = { a: "alpha", l: "line one\n" },
): CmdlineEnv {
  return {
    history: (kind) => history[kind === "?" ? "/" : kind] ?? [],
    register: (name) => registers[name],
  };
}

/** A line with its caret as `|`, keys typed, and how it ended. */
function line(
  kind: CmdlineKind,
  shown: string,
  e: CmdlineEnv = env(),
): {
  state: CmdlineState;
  done: "submit" | "cancel" | undefined;
  keys(keys: string): ReturnType<typeof line>;
  readonly shown: string;
} {
  const caret = shown.indexOf("|");
  const text = caret < 0 ? shown : shown.replace("|", "");
  let state: CmdlineState = {
    ...openCmdline(kind, text),
    caret: caret < 0 ? text.length : caret,
  };
  let done: "submit" | "cancel" | undefined;
  const self = {
    get state() {
      return state;
    },
    get done() {
      return done;
    },
    keys(keys: string) {
      for (const key of parseKeys(keys)) {
        if (done) throw new Error(`a key after the line ended: ${key}`);
        const result = cmdlineKey(state, key, e);
        state = result.state;
        done = result.done;
      }
      return self;
    },
    get shown() {
      return `${state.text.slice(0, state.caret)}|${state.text.slice(state.caret)}`;
    },
  };
  return self;
}

import { wordStartBefore } from "./text";
describe("the command line's keys", () => {
  it("<CR> (CTRL-M, CTRL-J) runs the line, wherever the caret is", () => {
    for (const k of ["<CR>", "<C-m>", "<C-j>"]) {
      const l = line(":", "s|p").keys(k);
      expect([l.done, l.state.text]).toEqual(["submit", "sp"]);
    }
  });

  it("<Esc>, CTRL-C and CTRL-[ leave it; <BS> and CTRL-H only an empty one", () => {
    for (const k of ["<Esc>", "<C-c>", "<C-[>"]) {
      expect(line(":", "abc").keys(k).done).toBe("cancel");
    }
    const l = line("/", "ab").keys("<BS>");
    expect(l.shown).toBe("a|");
    l.keys("<C-h>");
    expect([l.shown, l.done]).toEqual(["|", undefined]);
    l.keys("<BS>");
    expect(l.done).toBe("cancel");
    expect(line(":", "").keys("<C-h>").done).toBe("cancel");
    // <BS> takes a grapheme
    expect(line(":", "e👍🏽|x").keys("<BS>").shown).toBe("e|x");
  });

  it("typing and the caret: in the middle of the line, as an editor", () => {
    const l = line(":", "sbar").keys("<Home><Right>/foo/<End>/");
    expect(l.shown).toBe("s/foo/bar/|");
    l.keys("<C-b>X<C-e>Y");
    expect(l.shown).toBe("Xs/foo/bar/Y|");
    expect(line(":", "a|bc").keys("<Del>").shown).toBe("a|c");
  });

  it("CTRL-W deletes the word before the caret, CTRL-U all before it", () => {
    expect(wordStartBefore("foo bar", 7)).toBe(4);
    expect(wordStartBefore("foo bar  ", 9)).toBe(4);
    expect(wordStartBefore("s/foo/", 6)).toBe(5);
    expect(wordStartBefore("s/foo", 5)).toBe(2);
    expect(wordStartBefore("日本語 で", 5)).toBe(4);
    // a word ends where the script changes, as insert mode's CTRL-W has it
    expect(wordStartBefore("漢字かな", 4)).toBe(2);
    expect(wordStartBefore("", 0)).toBe(0);
    expect(line(":", "e foo/bar.ts").keys("<C-w>").shown).toBe("e foo/bar.|");
    expect(line(":", "e foo| bar").keys("<C-w>").shown).toBe("e | bar");
    expect(line(":", "s/a/|b/g").keys("<C-u>").shown).toBe("|b/g");
    // on an empty line neither leaves it (only <BS> does)
    expect(line(":", "").keys("<C-w><C-u>").done).toBeUndefined();
  });

  it("<Up> / <Down>: the entries that start with the text before the caret; past the newest, the line as it was", () => {
    const e = env({ ":": ["set ic", "sp", "set hls", "w"] });
    const l = line(":", "se", e);
    l.keys("<Up>");
    expect(l.state.text).toBe("set hls");
    l.keys("<Up>");
    expect(l.state.text).toBe("set ic");
    l.keys("<Up>");
    expect(l.state.text).toBe("set ic");
    l.keys("<Down>");
    expect(l.state.text).toBe("set hls");
    l.keys("<Down>");
    expect(l.state.text).toBe("se");
    l.keys("<Down>");
    expect(l.state.text).toBe("se");
    // an edit starts a new walk with the new prefix
    l.keys("<C-u>s<Up>");
    expect(l.state.text).toBe("set hls");
    // so does the input's own typing
    const typed = cmdlineTyped(l.state, "sp", 2);
    expect(cmdlineKey(typed, "<Up>", e).state.text).toBe("sp");
  });

  it("CTRL-P / CTRL-N, <S-Up> / <S-Down>, <PageUp> / <PageDown>: all of the history", () => {
    const e = env({ ":": ["set ic", "sp", "w"] });
    const l = line(":", "s", e);
    l.keys("<C-p>");
    expect(l.state.text).toBe("w");
    l.keys("<S-Up>");
    expect(l.state.text).toBe("sp");
    l.keys("<PageUp>");
    expect(l.state.text).toBe("set ic");
    l.keys("<C-n><PageDown><S-Down>");
    expect(l.state.text).toBe("s");
  });

  it("/ and ? read the search history, : its own", () => {
    const e = env({ ":": ["w"], "/": ["foo"] });
    expect(line("?", "", e).keys("<Up>").state.text).toBe("foo");
    expect(line(":", "", e).keys("<Up>").state.text).toBe("w");
  });

  it("CTRL-R {register} inserts the register at the caret, as one line; <Esc> only ends the wait", () => {
    const l = line("/", "x|y").keys("<C-r>");
    expect(l.state.awaitingRegister).toBe(true);
    l.keys("a");
    expect(l.shown).toBe("xalpha|y");
    l.keys("<C-r>l");
    expect(l.shown).toBe("xalphaline one|y");
    l.keys("<C-r><Esc>");
    expect([l.done, l.state.awaitingRegister]).toEqual([undefined, false]);
    l.keys("<C-r>z");
    expect(l.shown).toBe("xalphaline one|y");
    expect(registerAsLine("a\nb\n")).toBe("a b");
  });

  it("<Paste> pastes the clipboard as one line; <Tab> completes nothing", () => {
    const e: CmdlineEnv = env({}, { "+": "one\ntwo\n" });
    expect(line(":", "e |", e).keys("<Paste>").shown).toBe("e one two|");
    expect(line(":", "e").keys("<Tab>").state.text).toBe("e");
  });

  it("which keys the page gives the reducer, the input, or neither", () => {
    const empty = openCmdline(":");
    const some = openCmdline(":", "x");
    expect(cmdlineKeyRoute(some, "a")).toBe("input");
    expect(cmdlineKeyRoute(some, " ")).toBe("input");
    expect(cmdlineKeyRoute(some, "<Left>")).toBe("input");
    expect(cmdlineKeyRoute(some, "<D-v>")).toBe("input");
    expect(cmdlineKeyRoute(some, "<C-v>")).toBe("input");
    expect(cmdlineKeyRoute(some, "<S-Space>")).toBe("input");
    expect(cmdlineKeyRoute(some, "<S-Insert>")).toBe("input");
    expect(cmdlineKeyRoute(some, "<BS>")).toBe("input");
    expect(cmdlineKeyRoute(empty, "<BS>")).toBe("reducer");
    for (const k of ["<CR>", "<Esc>", "<Up>", "<C-r>", "<C-w>", "<Tab>"]) {
      expect(cmdlineKeyRoute(some, k)).toBe("reducer");
    }
    // A key the line does not own is the input's, whatever it does there.
    expect(cmdlineKeyRoute(some, "<C-x>")).toBe("input");
    expect(cmdlineKeyRoute({ ...some, awaitingRegister: true }, "a")).toBe(
      "reducer",
    );
  });
});
