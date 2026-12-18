import { describe, expect, it } from "vitest";
import { helpText, readArgs, readLine } from "./commandLine.js";
import {
  PANE_DECLARATION,
  PANE_DECLARATIONS,
  TERM_DECLARATION,
  mintPageId,
  paneRequest,
  paneWhere,
  readSelector,
  readSize,
  workspaceOf,
  wordsReadOnly,
  type PaneRequest,
} from "./paneCommands.js";

const TABLE = { all: () => PANE_DECLARATIONS };

/** A line typed at `:`, read into a request (or its refusal). */
function typed(line: string): PaneRequest | string {
  const read = readLine(TABLE, line);
  if (read.kind !== "run")
    return read.kind === "refused" ? read.message : read.kind;
  const request = paneRequest(read.invocation);
  return "error" in request ? request.error : request;
}

/** The same words as `devhub --tell pane …` or a binding's args send them. */
function told(name: "pane" | "term", ...words: string[]): PaneRequest | string {
  const read = readArgs(
    name === "pane" ? PANE_DECLARATION : TERM_DECLARATION,
    words,
  );
  if (read.kind !== "run")
    return read.kind === "refused" ? read.message : read.kind;
  const request = paneRequest(read.invocation);
  return "error" in request ? request.error : request;
}

describe("selectors", () => {
  it("reads ids, focused, self and positions, in a tab or the one on screen", () => {
    expect(readSelector("rab12cd34")).toEqual({ kind: "id", id: "rab12cd34" });
    expect(readSelector("focused")).toEqual({ kind: "focused" });
    expect(readSelector("self")).toEqual({ kind: "self" });
    expect(readSelector("bottom-right")).toEqual({
      kind: "position",
      where: "bottom-right",
    });
    expect(readSelector("t2/left")).toEqual({
      kind: "position",
      where: "left",
      tab: 2,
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
      expect(readSelector(bad)).toMatchObject({
        error: expect.stringContaining("はペーンを指していません"),
      });
  });
});

describe("sizes", () => {
  it("reads cells, steps and shares", () => {
    expect(readSize("40")).toEqual({ kind: "cells", cells: 40 });
    expect(readSize("+5")).toEqual({ kind: "step", cells: 5 });
    expect(readSize("-5")).toEqual({ kind: "step", cells: -5 });
    expect(readSize("30%")).toEqual({ kind: "percent", percent: 30 });
  });
  it("refuses the rest", () => {
    for (const bad of ["0", "100%", "+5%", "x", "4.5"])
      expect(readSize(bad)).toHaveProperty("error");
  });
});

describe("pane", () => {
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
    // How it is shown is its profile's kind's (#337): no flag chooses it.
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
      tab: "next",
    });
    expect(told("pane", "tab", "3")).toEqual({ kind: "tab-select", tab: 3 });
    expect(told("pane", "tab", "move", "1")).toEqual({
      kind: "tab-move",
      to: 1,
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
      pane: { kind: "position", where: "left" },
      to: "new-tab",
    });
    expect(told("pane", "move", "rab12cd34", "tab", "2")).toEqual({
      kind: "move",
      pane: { kind: "id", id: "rab12cd34" },
      to: { tab: 2 },
    });
    // Beside a pane named, on that side of it (a drag's drop on its half).
    expect(
      told("pane", "move", "rab12cd34", "down", "--of", "rcd34ef56"),
    ).toEqual({
      kind: "move",
      pane: { kind: "id", id: "rab12cd34" },
      to: { beside: { kind: "id", id: "rcd34ef56" }, side: "down" },
    });
    expect(
      told("pane", "move", "rab12cd34", "new-tab", "--of", "rcd34ef56"),
    ).toBe("--of には側を付けてください: left、right、up、down");
    // Along a whole edge of another tab (a drag's drop on that tab's edge).
    expect(told("pane", "move", "rab12cd34", "left", "--tab", "2")).toEqual({
      kind: "move",
      pane: { kind: "id", id: "rab12cd34" },
      to: { tab: 2, side: "left" },
    });
    expect(
      told("pane", "move", "rab12cd34", "left", "--tab=2", "--of=rcd34ef56"),
    ).toBe("--of はペーン、--tab はタブを指します。どちらかにしてください");
    expect(told("pane", "move", "rab12cd34", "left", "--tab", "x")).toBe(
      "--tab にはタブの番号 (1 が最初) を渡してください",
    );
  });

  it("reads a whole tab put into another", () => {
    expect(told("pane", "tab", "join", "2", "left")).toEqual({
      kind: "tab-join",
      tab: 2,
      side: "left",
    });
    expect(
      told("pane", "tab", "join", "2", "down", "--of", "rcd34ef56"),
    ).toEqual({
      kind: "tab-join",
      tab: 2,
      side: "down",
      of: { kind: "id", id: "rcd34ef56" },
    });
  });

  it("reads resize and needs a size", () => {
    expect(told("pane", "resize", "self", "--width", "+4")).toEqual({
      kind: "resize",
      pane: { kind: "self" },
      width: { kind: "step", cells: 4 },
    });
    expect(told("pane", "resize", "self")).toMatch(/--width か --height/);
  });

  it("switches what a view shows: the pane and the thing by its id", () => {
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

  it("reads asks and answers", () => {
    expect(told("pane", "answer", "a1", "pane")).toEqual({
      kind: "answer",
      ask: "a1",
      answer: "pane",
    });
    // Any word reads: the question says which of its words answer it.
    expect(told("pane", "answer", "a1", "terminal")).toEqual({
      kind: "answer",
      ask: "a1",
      answer: "terminal",
    });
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
      range: { lines: 200 },
      ansi: false,
    });
    expect(told("term", "capture", "self", "--screen", "--ansi")).toMatchObject(
      {
        range: "screen",
        ansi: true,
      },
    );
    expect(told("term", "capture", "self", "--screen", "--all")).toMatch(
      /のどれか 1 つを付けてください/,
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
      pane: { kind: "position", where: "left" },
      signal: "INT",
    });
    expect(typeof told("term", "signal", "left", "9")).toBe("string");
  });
});

describe("the declarations", () => {
  it("read every line one way", () => {
    // `pane` and `term` take no line two signatures accept: helpText lists them all.
    expect(helpText(PANE_DECLARATION)).toContain("pane split");
    expect(helpText(TERM_DECLARATION)).toContain("term capture");
  });

  it("say which first words only read", () => {
    expect(wordsReadOnly("pane", ["list"])).toBe(true);
    expect(wordsReadOnly("pane", ["split", "right"])).toBe(false);
    expect(wordsReadOnly("term", ["capture", "self"])).toBe(true);
    expect(wordsReadOnly("term", ["keys", "self", "<CR>"])).toBe(false);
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

describe("page ids", () => {
  it("are what a selector reads as an id", () => {
    for (let i = 0; i < 50; i++)
      expect(readSelector(mintPageId())).toMatchObject({ kind: "id" });
  });
});

describe("pane broadcast", () => {
  it("reads on, off and toggle, for the tab on screen or the one --tab names", () => {
    expect(told("pane", "broadcast", "on")).toEqual({
      kind: "broadcast",
      to: "on",
    });
    expect(told("pane", "broadcast", "off", "--tab", "2")).toEqual({
      kind: "broadcast",
      to: "off",
      tab: 2,
    });
    expect(typed("pane broadcast toggle")).toEqual({
      kind: "broadcast",
      to: "toggle",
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
      pane: { kind: "position", where: "left" },
      to: "on",
    });
  });

  it("refuses another word, and none", () => {
    expect(told("pane", "fix", "width")).toEqual(expect.any(String));
    expect(told("pane", "fix")).toEqual(expect.any(String));
  });
});
