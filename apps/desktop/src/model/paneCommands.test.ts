import { describe, expect, it } from "vitest";
import { helpText, readArgs, readLine } from "./commandLine.js";
import {
  PANE_DECLARATION,
  PANE_DECLARATIONS,
  TERM_DECLARATION,
  paneRequest,
  paneWhere,
  readPaneArgs,
  readSelector,
  readsOnly,
  readSize,
  workspaceOf,
  type PaneRequest,
} from "./paneCommands.js";
import { aPageId, aPaneId } from "./ids.testKit.js";
import { mintId, type PaneId } from "./ids.js";
import type { Invocation } from "./commandLine.js";
import { Refusal } from "./refusal.js";

const PANE = aPaneId("11111111-1111-4111-8111-111111111111");
const OTHER = aPaneId("22222222-2222-4222-8222-222222222222");
const PAGE = aPageId("33333333-3333-4333-8333-333333333333");
const LEFT = { kind: "position", where: "left", tab: { kind: "on-screen" } };

/** What was asked, or the words it is refused in. */
function asked(invocation: Invocation): PaneRequest | string {
  try {
    return paneRequest(invocation);
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

const TABLE = { all: () => PANE_DECLARATIONS };

/** A line typed at `:`. */
function typed(line: string): PaneRequest | string {
  const read = readLine(TABLE, line);
  if (read.kind !== "run")
    return read.kind === "refused" ? read.message : read.kind;
  return asked(read.invocation);
}

/** The same words as `devhub --tell pane …` or a binding's args send them. */
function told(name: "pane" | "term", ...words: string[]): PaneRequest | string {
  const read = readArgs(
    name === "pane" ? PANE_DECLARATION : TERM_DECLARATION,
    words,
  );
  if (read.kind !== "run")
    return read.kind === "refused" ? read.message : read.kind;
  return asked(read.invocation);
}

describe("selectors", () => {
  it("reads ids, focused, self and positions, in a tab or the one on screen", () => {
    expect(readSelector(PANE)).toEqual({ kind: "id", id: PANE });
    expect(readSelector("focused")).toEqual({ kind: "focused" });
    expect(readSelector("self")).toEqual({ kind: "self" });
    expect(readSelector("bottom-right")).toEqual({
      kind: "position",
      where: "bottom-right",
      tab: { kind: "on-screen" },
    });
    expect(readSelector("t2/left")).toEqual({
      kind: "position",
      where: "left",
      tab: { kind: "number", number: 2 },
    });
  });

  it("reads a page by its kind: by its id, or by what a person calls it", () => {
    expect(readSelector(`browser:${PAGE}`)).toEqual({
      kind: "page",
      pageId: PAGE,
    });
    expect(readSelector("editor:3")).toEqual({
      kind: "page-called",
      pageKind: "editor",
      label: "3",
    });
  });

  it("refuses what names no pane, saying what does", () => {
    for (const bad of [
      "%3",
      "ws-abc:1.0",
      "t0/left",
      "t2/",
      "rABCDEFGH",
      "r123",
    ])
      expect(() => readSelector(bad)).toThrow(/はペーンを指していません/u);
  });
});

describe("sizes", () => {
  it("reads cells, steps and shares", () => {
    expect(readSize("40")).toEqual({ kind: "cells", cells: 40 });
    expect(readSize("+5")).toEqual({ kind: "step", step: 5 });
    expect(readSize("-5")).toEqual({ kind: "step", step: -5 });
    expect(readSize("30%")).toEqual({ kind: "percent", percent: 30 });
  });
  it("refuses the rest", () => {
    for (const bad of ["0", "100%", "+5%", "x", "4.5"])
      expect(() => readSize(bad)).toThrow(Refusal);
  });
});

describe("pane", () => {
  it("says what a new pane's --size may be, whatever else is written", () => {
    for (const bad of ["x", "+5", "-5", "4.5"])
      expect(told("pane", "split", "right", `--size=${bad}`)).toBe(
        "--size は新しいペーンの大きさです: 40 か 30%",
      );
  });

  it("reads the same from the command line and from words", () => {
    const line = typed("pane split right --size 30% --focus npm run dev");
    const words = told(
      "pane",
      "split",
      "right",
      "--size",
      "30%",
      "--focus",
      "npm",
      "run",
      "dev",
    );
    expect(line).toEqual(words);
    expect(line).toEqual({
      kind: "split",
      direction: "right",
      of: { kind: "focused" },
      size: { kind: "percent", percent: 30 },
      focus: true,
      page: {
        kind: "terminal",
        command: ["npm", "run", "dev"],
        keep: false,
      },
    });
  });

  it("passes a command's own flags after --", () => {
    expect(
      told("pane", "split", "down", "--keep", "--", "pnpm", "test", "--watch"),
    ).toMatchObject({
      page: {
        kind: "terminal",
        command: ["pnpm", "test", "--watch"],
        keep: true,
      },
    });
  });

  it("reads what goes in a new pane: a terminal, a kind, or the picker, never two and never a terminal's flags with another", () => {
    expect(told("pane", "split", "right")).toMatchObject({
      page: { kind: "terminal", command: [], keep: false },
    });
    expect(told("pane", "split", "right", "--kind", "browser")).toMatchObject({
      page: { kind: "browser" },
    });
    expect(told("pane", "split", "left", "--choose")).toMatchObject({
      page: { kind: "choose" },
    });
    expect(told("pane", "tab", "new", "--choose")).toMatchObject({
      kind: "tab-new",
      page: { kind: "choose" },
    });
    expect(
      told("pane", "split", "right", "--kind", "editor", "--choose"),
    ).toMatch(/どれか 1 つにしてください|どちらかにしてください/);
    expect(told("pane", "split", "right", "--choose", "vim")).toMatch(
      /ではこの行のターミナルを置きません/,
    );
    expect(
      told("pane", "split", "right", "--kind", "editor", "--keep"),
    ).toMatch(/ではこの行のターミナルを置きません/);
    expect(typeof told("pane", "split", "right", "--kind", "chart")).toBe(
      "string",
    );
  });

  it("reads a new Agent's start as agent new's flags, and only with --kind agent", () => {
    expect(told("pane", "split", "right", "--kind", "agent")).toMatchObject({
      page: { kind: "agent" },
    });
    expect(
      told(
        "pane",
        "tab",
        "new",
        "--kind",
        "agent",
        "--profile",
        "codex",
        "--name",
        "fix",
        "--model",
        "m1",
      ),
    ).toMatchObject({
      page: {
        kind: "agent",
        start: { profile: "codex", name: "fix", model: "m1" },
      },
    });
    // How it is shown is its profile's kind's.
    for (const flag of ["--gui", "--tui"])
      expect(told("pane", "split", "right", "--kind", "agent", flag)).toMatch(
        new RegExp(`${flag} というフラグはありません`, "u"),
      );
    expect(told("pane", "split", "right", "--profile", "codex")).toMatch(
      /--kind agent と一緒に使います/,
    );
    expect(
      told("pane", "split", "right", "--choose", "--profile", "codex"),
    ).toMatch(/--kind agent と一緒に使います/);
  });

  it("reads every tab form", () => {
    expect(told("pane", "tab", "new")).toEqual({
      kind: "tab-new",
      focus: false,
      page: { kind: "terminal", command: [], keep: false },
    });
    expect(told("pane", "tab", "next")).toEqual({
      kind: "tab-select",
      tab: { kind: "next" },
    });
    expect(told("pane", "tab", "3")).toEqual({
      kind: "tab-select",
      tab: { kind: "number", number: 3 },
    });
    expect(told("pane", "tab", "move", "1")).toEqual({
      kind: "tab-move",
      to: { kind: "number", number: 1 },
    });
    expect(told("pane", "tab", "rename", "build", "logs")).toEqual({
      kind: "tab-rename",
      name: "build logs",
    });
    expect(told("pane", "tab", "rename")).toEqual({
      kind: "tab-rename",
      name: "",
    });
    expect(typeof told("pane", "tab", "0")).toBe("string");
  });

  it("reads moves to an edge, a new tab and tab N", () => {
    expect(told("pane", "move", "left", "new-tab")).toEqual({
      kind: "move",
      pane: LEFT,
      to: { kind: "new-tab" },
    });
    expect(told("pane", "move", PANE, "tab", "2")).toEqual({
      kind: "move",
      pane: { kind: "id", id: PANE },
      to: { kind: "tab", tab: { kind: "number", number: 2 } },
    });
    // A drag's drop on the half of a pane.
    expect(told("pane", "move", PANE, "down", "--of", OTHER)).toEqual({
      kind: "move",
      pane: { kind: "id", id: PANE },
      to: { kind: "beside", of: { kind: "id", id: OTHER }, side: "down" },
    });
    expect(told("pane", "move", PANE, "new-tab", "--of", OTHER)).toBe(
      "--of には側を付けてください: left、right、up、down",
    );
    // A drag's drop on the edge of another tab.
    expect(told("pane", "move", PANE, "left", "--tab", "2")).toEqual({
      kind: "move",
      pane: { kind: "id", id: PANE },
      to: {
        kind: "tab-edge",
        tab: { kind: "number", number: 2 },
        side: "left",
      },
    });
    expect(told("pane", "move", PANE, "left", "--tab=2", `--of=${OTHER}`)).toBe(
      "--of はペーン、--tab はタブを指します。どちらかにしてください",
    );
    expect(told("pane", "move", PANE, "left", "--tab", "x")).toBe(
      "--tab: x は 1 以上の整数ではありません",
    );
  });

  it("reads a whole tab put into another", () => {
    expect(told("pane", "tab", "join", "2", "left")).toEqual({
      kind: "tab-join",
      tab: { kind: "number", number: 2 },
      to: { kind: "tab-edge", tab: { kind: "on-screen" }, side: "left" },
    });
    expect(told("pane", "tab", "join", "2", "down", "--of", OTHER)).toEqual({
      kind: "tab-join",
      tab: { kind: "number", number: 2 },
      to: { kind: "beside", of: { kind: "id", id: OTHER }, side: "down" },
    });
  });

  it("reads resize and needs a size", () => {
    expect(told("pane", "resize", "self", "--width", "+4")).toEqual({
      kind: "resize",
      pane: { kind: "self" },
      width: { kind: "step", step: 4 },
    });
    expect(told("pane", "resize", "self")).toMatch(/--width か --height/);
  });

  it("switches what a pane shows: the pane, and the page as it is typed", () => {
    expect(told("pane", "switch", "focused", "12")).toEqual({
      kind: "switch",
      pane: { kind: "focused" },
      to: "12",
    });
  });

  it("zooms the focused pane when none is named", () => {
    expect(told("pane", "zoom")).toEqual({
      kind: "zoom",
      pane: { kind: "focused" },
    });
  });

  it("refuses a selector that names no pane", () => {
    expect(told("pane", "close", "%3")).toMatch(/はペーンを指していません/);
  });

  it("names every action where none or a wrong one is given, and what a pane is where none is", () => {
    for (const words of [[], ["cpture"]])
      expect(told("term", ...words)).toMatch(
        /"type"、"keys"、"paste"、"capture"、"wait"、"run"、"signal"/u,
      );
    expect(told("pane", "close")).toMatch(
      /^pane の pane（ペーン: id（pane list の）/u,
    );
  });

  it("reads asks and answers", () => {
    expect(told("pane", "answer", "a1", "pane")).toEqual({
      kind: "answer",
      ask: "a1",
      answer: "pane",
    });
    // The question says which of its words answer it.
    expect(told("pane", "answer", "a1", "terminal")).toEqual({
      kind: "answer",
      ask: "a1",
      answer: "terminal",
    });
  });

  it("reads a terminal's grants to say or to set, the pane with the keys when none is named", () => {
    expect(told("pane", "access")).toEqual({
      kind: "access",
      pane: { kind: "focused" },
      settings: false,
      set: [],
    });
    expect(
      told(
        "pane",
        "access",
        PANE,
        "--settings",
        "--run",
        "on",
        "--read",
        "off",
      ),
    ).toEqual({
      kind: "access",
      pane: { kind: "id", id: PANE },
      settings: true,
      set: [
        { grant: "read", on: false },
        { grant: "run", on: true },
      ],
    });
    expect(typeof told("pane", "access", PANE, "--type", "maybe")).toBe(
      "string",
    );
  });

  it("takes --workspace on every form", () => {
    for (const signature of [
      ...(PANE_DECLARATION.signatures ?? []),
      ...(TERM_DECLARATION.signatures ?? []),
    ])
      expect(signature.flags?.map((f) => f.name)).toContain("workspace");
    const read = readArgs(PANE_DECLARATION, ["list", "--workspace", "alpha"]);
    expect(read.kind === "run" && workspaceOf(read.invocation)).toBe("alpha");
  });
});

describe("term", () => {
  it("types the words as one text", () => {
    expect(told("term", "type", "self", "echo", "hi")).toEqual({
      kind: "type",
      pane: { kind: "self" },
      text: "echo hi",
    });
  });

  /** None of these is declared a list or an object, so each is what was written. */
  const AS_WRITTEN = [
    "[ -f x ] && echo y",
    "[80, 100]",
    '{"a": 1}',
    "{ make; make test; } 2>&1",
    "[",
    "{",
    '"quoted" and more',
    '"',
    "it's",
    "a\\b",
    "-v を付けて",
    "-3",
    "-- a comment",
    "--all of them",
    "a --text=b",
    "true",
    "007",
    "",
    " two  blanks ",
  ];

  it.each(AS_WRITTEN)("takes text as it is written: %j", (text) => {
    for (const verb of ["type", "paste"])
      expect(told("term", verb, "self", text)).toMatchObject({
        kind: verb,
        text,
      });
    expect(told("term", "type", "self", "--", text)).toMatchObject({ text });
    expect(told("term", "keys", "self", text)).toMatchObject({ keys: [text] });
    expect(told("term", "run", "--", "sh", "-c", text)).toMatchObject({
      command: ["sh", "-c", text],
    });
    expect(told("pane", "split", "right", "--", text)).toMatchObject({
      page: { command: [text] },
    });
    expect(told("pane", "tab", "rename", text)).toMatchObject({ name: text });
  });

  it.each([...AS_WRITTEN, "-v", "--focus", "--text=two words", "--"])(
    "takes a flag's value as it is written, either way it is given: %j",
    (cwd) => {
      const page = { page: { cwd } };
      expect(told("pane", "split", "right", "--cwd", cwd)).toMatchObject(page);
      expect(told("pane", "split", "right", `--cwd=${cwd}`)).toMatchObject(
        page,
      );
    },
  );

  it("takes a pattern as it is written", () => {
    for (const pattern of ["[0-9]+ passed", "\\d+", "[{]3|it's"])
      for (const words of [["--text", pattern], [`--text=${pattern}`]])
        expect(told("term", "wait", "self", ...words)).toMatchObject({
          until: { kind: "text", pattern },
        });
  });

  it("takes a word shaped as an option for text after -- only, and says so", () => {
    for (const text of ["-v", "--verbose", "--text=two words"]) {
      expect(told("term", "type", "self", "--", text)).toMatchObject({ text });
      expect(told("term", "type", "self", text)).toMatch(/-- の後に/u);
    }
  });

  it("reads a lone - from what is piped in, and takes it as text after --", () => {
    for (const verb of ["type", "paste"]) {
      const piped = { kind: verb, pane: { kind: "self" }, stdin: true };
      expect(told("term", verb, "self", "-")).toMatchObject(piped);
      expect(told("term", "--workspace", "w", verb, "self", "-")).toMatchObject(
        piped,
      );
      expect(typed(`term ${verb} self -`)).toMatchObject(piped);
      const text = { kind: verb, pane: { kind: "self" } };
      expect(told("term", verb, "self", "--", "-")).toEqual({
        ...text,
        text: "-",
      });
      expect(told("term", verb, "--", "self", "-")).toEqual({
        ...text,
        text: "-",
      });
      expect(typed(`term ${verb} self -- -`)).toEqual({ ...text, text: "-" });
      expect(told("term", verb, "self", "-", "a")).toEqual({
        ...text,
        text: "- a",
      });
      expect(told("term", verb, "self", "a", "-")).toEqual({
        ...text,
        text: "a -",
      });
    }
    for (const words of [["-"], ["--", "-"]])
      expect(told("term", "keys", "self", ...words)).toEqual({
        kind: "keys",
        pane: { kind: "self" },
        keys: ["-"],
      });
  });

  it("takes text on the line by the line's own quoting, never as JSON", () => {
    expect(typed("term type self -- [ -f x ] && echo y")).toMatchObject({
      text: "[ -f x ] && echo y",
    });
    expect(typed('term type self "[ -f x ] && echo y"')).toMatchObject({
      text: "[ -f x ] && echo y",
    });
    expect(typed("term keys self [ {")).toMatchObject({ keys: ["[", "{"] });
    expect(typed("term wait self --text [0-9]+")).toMatchObject({
      until: { pattern: "[0-9]+" },
    });
    expect(typed("pane tab rename [WIP] fix")).toMatchObject({
      name: "[WIP] fix",
    });
  });

  it("keeps keys apart", () => {
    expect(told("term", "keys", "focused", "<C-c>", "<CR>")).toEqual({
      kind: "keys",
      pane: { kind: "focused" },
      keys: ["<C-c>", "<CR>"],
    });
  });

  it("captures the last lines by default, or one other range", () => {
    expect(told("term", "capture", "self")).toEqual({
      kind: "capture",
      pane: { kind: "self" },
      range: { kind: "lines", lines: 200 },
      ansi: false,
    });
    expect(told("term", "capture", "self", "--screen", "--ansi")).toMatchObject(
      {
        range: { kind: "screen" },
        ansi: true,
      },
    );
    expect(told("term", "capture", "self", "--screen", "--all")).toMatch(
      /付けられるのは .* のどれか 1 つだけ/,
    );
  });

  it("waits for exactly one thing, and checks the pattern", () => {
    expect(told("term", "wait", "self", "--text", "ready")).toEqual({
      kind: "wait",
      pane: { kind: "self" },
      until: { kind: "text", pattern: "ready" },
      timeoutSeconds: 60,
    });
    expect(told("term", "wait", "self")).toMatch(/のどれか 1 つ/);
    expect(told("term", "wait", "self", "--exit", "--idle", "2")).toMatch(
      /のどれか 1 つを付けてください/,
    );
    expect(told("term", "wait", "self", "--text", "(")).toMatch(/--text/);
  });

  it("runs a command, which it needs", () => {
    expect(told("term", "run", "--timeout", "5", "--", "ls", "-la")).toEqual({
      kind: "run",
      command: ["ls", "-la"],
      keep: false,
      detach: false,
      timeoutSeconds: 5,
    });
    expect(told("term", "run", "--detach", "--", "npm", "start")).toMatchObject(
      { detach: true, keep: true },
    );
    expect(typeof told("term", "run")).toBe("string");
  });

  it("signals by name only", () => {
    expect(told("term", "signal", "left", "INT")).toEqual({
      kind: "signal",
      pane: LEFT,
      signal: "INT",
    });
    expect(typeof told("term", "signal", "left", "9")).toBe("string");
  });
});

describe("the declarations", () => {
  it("read every line one way", () => {
    // `helpText` lists them all: `pane` and `term` take no line two signatures
    // accept.
    expect(helpText(PANE_DECLARATION)).toContain("pane split");
    expect(helpText(TERM_DECLARATION)).toContain("term capture");
  });

  it("say which lines only read, by what they ask and not by their first word", () => {
    const reads = (name: "pane" | "term", ...words: string[]) => {
      const read = readPaneArgs(name, words);
      if (read.kind !== "request") throw new Error(JSON.stringify(read));
      return readsOnly(read.request);
    };
    for (const at of [[], ["--workspace", "w"], ["--workspace=w"]]) {
      expect(reads("pane", ...at, "list")).toBe(true);
      expect(reads("pane", ...at, "asks")).toBe(true);
      expect(reads("term", ...at, "capture", "self")).toBe(true);
      expect(reads("term", ...at, "wait", "self", "--exit")).toBe(true);
      expect(reads("pane", ...at, "split", "right")).toBe(false);
      expect(reads("term", ...at, "keys", "self", "<CR>")).toBe(false);
    }
    // A Workspace named as a verb.
    expect(reads("term", "--workspace", "capture", "type", "self", "x")).toBe(
      false,
    );
  });
});

describe("where a pane is in its tab", () => {
  const pane = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    width,
    height,
  });
  it("names corners, sides, the middle and the whole", () => {
    const whole = pane(0, 0, 100, 40);
    expect(paneWhere(whole, [whole])).toBe("whole");
    const grid = [
      pane(0, 0, 33, 20),
      pane(34, 0, 33, 20),
      pane(68, 0, 32, 20),
      pane(0, 21, 100, 19),
    ];
    expect(grid.map((one) => paneWhere(one, grid))).toEqual([
      "top-left",
      "top-middle",
      "top-right",
      "bottom",
    ]);
  });
  it("is said in the words a selector reads", () => {
    const grid = [
      pane(0, 0, 33, 20),
      pane(34, 0, 33, 20),
      pane(68, 0, 32, 20),
      pane(0, 21, 100, 19),
    ];
    for (const one of grid)
      expect(readSelector(paneWhere(one, grid))).toMatchObject({
        kind: "position",
      });
  });
});

describe("pane ids", () => {
  it("are what a selector reads as an id", () => {
    for (let i = 0; i < 50; i++)
      expect(readSelector(mintId<PaneId>())).toMatchObject({ kind: "id" });
  });
});

describe("pane broadcast", () => {
  it("reads on, off and toggle, for the tab on screen or the one --tab names", () => {
    expect(told("pane", "broadcast", "on")).toEqual({
      kind: "broadcast",
      to: "on",
      tab: { kind: "on-screen" },
    });
    expect(told("pane", "broadcast", "off", "--tab", "2")).toEqual({
      kind: "broadcast",
      to: "off",
      tab: { kind: "number", number: 2 },
    });
    expect(typed("pane broadcast toggle")).toEqual({
      kind: "broadcast",
      to: "toggle",
      tab: { kind: "on-screen" },
    });
  });

  it("refuses another word, and none", () => {
    expect(told("pane", "broadcast", "all")).toEqual(expect.any(String));
    expect(told("pane", "broadcast")).toEqual(expect.any(String));
    expect(told("pane", "broadcast", "on", "--tab", "0")).toEqual(
      expect.any(String),
    );
  });
});

describe("pane fix", () => {
  it("reads on, off and toggle, for the focused pane or the one named", () => {
    expect(told("pane", "fix", "toggle")).toEqual({
      kind: "fix",
      pane: { kind: "focused" },
      to: "toggle",
    });
    expect(told("pane", "fix", "on", "left")).toEqual({
      kind: "fix",
      pane: LEFT,
      to: "on",
    });
  });

  it("refuses another word, and none", () => {
    expect(told("pane", "fix", "width")).toEqual(expect.any(String));
    expect(told("pane", "fix")).toEqual(expect.any(String));
  });
});
