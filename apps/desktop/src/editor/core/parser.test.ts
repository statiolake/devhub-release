import { describe, expect, it } from "vitest";
import { parseKeys } from "./keys";
import {
  awaitedLine,
  commit,
  INITIAL,
  isPending,
  step,
  submitLine,
  type Command,
  type ParserState,
  type StepResult,
} from "./parser";
import { tableKeymap } from "./tableKeymap.testKit";

const keymap = tableKeymap({
  normal: {
    d: { kind: "operator", id: "delete", charsAfterTarget: 0 },
    c: { kind: "operator", id: "change", charsAfterTarget: 0 },
    gu: { kind: "operator", id: "lowercase", charsAfterTarget: 0 },
    w: { kind: "motion", id: "wordForward", chars: 0 },
    j: { kind: "motion", id: "down", chars: 0 },
    "0": { kind: "motion", id: "lineStart", chars: 0 },
    gg: { kind: "motion", id: "fileStart", chars: 0 },
    f: { kind: "motion", id: "findForward", chars: 1 },
    "/": { kind: "motion", id: "searchForward", chars: 0, line: "/" },
    x: { kind: "alias", id: "x", keys: parseKeys("dl") },
    l: { kind: "motion", id: "right", chars: 0 },
    r: { kind: "action", id: "replaceChar", chars: 1 },
    ":": { kind: "action", id: "cmdline", chars: 0, line: ":" },
  },
  visual: {
    d: { kind: "operator", id: "delete", charsAfterTarget: 0 },
    j: { kind: "motion", id: "down", chars: 0 },
  },
  operator: {
    w: { kind: "motion", id: "wordForward", chars: 0 },
    j: { kind: "motion", id: "down", chars: 0 },
    l: { kind: "motion", id: "right", chars: 0 },
    f: { kind: "motion", id: "findForward", chars: 1 },
    "/": { kind: "motion", id: "searchForward", chars: 0, line: "/" },
    d: { kind: "operatorLine" },
    s: { kind: "action", id: "deleteSurround", chars: 1 },
    // a count or a blank first takes one more (vim-surround's `cs2(`)
    S: {
      kind: "action",
      id: "changeSurround",
      chars: ({ chars }) =>
        /^[0-9 ]*$/u.test(chars.join("")) ? chars.length + 1 : 1,
    },
  },
  textObject: {
    "(": { kind: "textObject", id: "paren" },
    w: { kind: "textObject", id: "word" },
  },
  insert: {
    "<Char>": { kind: "insert", id: "type", chars: 0 },
    "<C-r>": { kind: "insert", id: "insertRegister", chars: 1 },
  },
});

const context = { recording: false, option: () => undefined };

/** Feed `keys` from the start; the last result. */
function feed(
  keys: string,
  mode: "normal" | "visual" | "insert" = "normal",
  from: ParserState = INITIAL,
): StepResult {
  let result: StepResult = { state: from };
  for (const key of parseKeys(keys)) {
    if (result.command || result.cancelled) {
      throw new Error(`${keys}: done before ${key}`);
    }
    result = step(result.state, key, mode, keymap, context);
  }
  return result;
}

function command(keys: string, mode?: "normal" | "visual" | "insert"): Command {
  const result = feed(keys, mode);
  if (!result.command) throw new Error(`${keys}: no command`);
  return result.command;
}

describe("the pending-key parser", () => {
  it("takes the register and the count in either order", () => {
    for (const keys of ['"a3dd', '3"add']) {
      expect(command(keys)).toMatchObject({
        kind: "operator",
        id: "delete",
        target: { kind: "line" },
        register: "a",
        count: 3,
      });
    }
  });

  it("multiplies the two counts, and has none when none is typed", () => {
    expect(command("2d3w")).toMatchObject({
      kind: "operator",
      id: "delete",
      target: { kind: "motion", id: "wordForward" },
      count: 6,
    });
    expect(command("d3w").count).toBe(3);
    expect(command("2dw").count).toBe(2);
    expect(command("dw").count).toBeUndefined();
    expect(command("10j").count).toBe(10);
  });

  it("reads 0 as a motion unless a count is being typed", () => {
    expect(command("0")).toMatchObject({ kind: "motion", id: "lineStart" });
    expect(command("10w")).toMatchObject({ kind: "motion", count: 10 });
  });

  it("forces a motion's type", () => {
    expect(command("dvj")).toMatchObject({
      kind: "operator",
      target: { kind: "motion", id: "down", forced: "v" },
    });
    expect(command("dVw")).toMatchObject({ target: { forced: "V" } });
    expect(command("d<C-v>j")).toMatchObject({ target: { forced: "<C-v>" } });
  });

  it("takes text objects after i and a, with counts", () => {
    expect(command("d2i(")).toMatchObject({
      kind: "operator",
      id: "delete",
      target: { kind: "textObject", id: "paren", objectKind: "inner" },
      count: 2,
    });
    expect(command("caw")).toMatchObject({
      target: {
        kind: "textObject",
        id: "word",
        objectKind: "around",
      },
    });
    expect(command("iw", "visual")).toMatchObject({
      kind: "textObject",
      id: "word",
      objectKind: "inner",
    });
  });

  it("an operator in visual mode acts on the selection at once", () => {
    expect(command('"bd', "visual")).toMatchObject({
      kind: "operator",
      target: { kind: "selection" },
      register: "b",
    });
  });

  it("takes character arguments, for motions inside an operator too", () => {
    expect(command("2f,")).toMatchObject({
      kind: "motion",
      chars: [","],
      count: 2,
    });
    expect(command("df,")).toMatchObject({ target: { chars: [","] } });
    expect(command("r<CR>")).toMatchObject({ kind: "action", chars: ["\r"] });
    // an operator-pending entry that continues the operator's keys (`ds`)
    expect(command('ds"')).toMatchObject({
      kind: "action",
      id: "deleteSurround",
      chars: ['"'],
    });
    // as many as the characters typed so far ask for
    expect(feed("dS2").command).toBeUndefined();
    expect(command("dS2(")).toMatchObject({ chars: ["2", "("] });
    expect(command("dS (")).toMatchObject({ chars: [" ", "("] });
  });

  it("takes an IME commit as the character argument", () => {
    const f = feed("f");
    expect(commit(f.state, "あい").command).toMatchObject({
      kind: "motion",
      id: "findForward",
      chars: ["あ"],
    });
    const df = feed("df");
    expect(commit(df.state, "漢").command).toMatchObject({
      kind: "operator",
      target: { chars: ["漢"] },
    });
  });

  it("drops an IME commit nothing waits for, and what was pending with it", () => {
    const d = feed("2d");
    const result = commit(d.state, "あ");
    expect(result.cancelled).toBe(true);
    expect(isPending(result.state)).toBe(false);
  });

  it("waits for a command line, and keeps the operator over it (d/foo)", () => {
    const slash = feed("d/");
    expect(awaitedLine(slash.state)).toBe("/");
    expect(submitLine(slash.state, "foo").command).toMatchObject({
      kind: "operator",
      target: { kind: "motion", id: "searchForward", line: "foo" },
    });
    const colon = feed(":");
    expect(awaitedLine(colon.state)).toBe(":");
    expect(submitLine(colon.state, "2").command).toMatchObject({
      kind: "action",
      id: "cmdline",
      line: "2",
    });
  });

  it("an alias is parsed as the keys it stands for, keeping count and register", () => {
    expect(command('"a3x')).toMatchObject({
      kind: "operator",
      id: "delete",
      target: { kind: "motion", id: "right" },
      register: "a",
      count: 3,
    });
  });

  it("an unknown key cancels what is pending", () => {
    for (const keys of ["dz", '"a2X', "gz", "2d3z", "diz", "X"]) {
      const result = feed(keys);
      expect(result.cancelled, keys).toBe(true);
      expect(result.state, keys).toBe(INITIAL);
      expect(result.command, keys).toBeUndefined();
    }
    // a key that is not a character, where a character is needed
    expect(feed("f<C-w>").cancelled).toBe(true);
    expect(feed('"<Tab>').cancelled).toBeUndefined();
  });

  it("keeps what is typed for the pending-keys display", () => {
    expect(feed('"a2d').state.typed).toEqual(['"', "a", "2", "d"]);
    expect(feed("g").state.typed).toEqual(["g"]);
    expect(isPending(feed("g").state)).toBe(true);
  });

  it("in insert mode looks a key up as it is, and types plain characters", () => {
    expect(command("x", "insert")).toMatchObject({
      kind: "insert",
      id: "type",
      chars: ["x"],
    });
    expect(command("<C-r>a", "insert")).toMatchObject({
      kind: "insert",
      id: "insertRegister",
      chars: ["a"],
    });
    // no counts or registers in insert mode
    expect(command("3", "insert")).toMatchObject({ id: "type", chars: ["3"] });
    expect(feed("<C-z>", "insert").cancelled).toBe(true);
  });
});
