import { aPageId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";

import { settingsPath } from "./menuPath.js";
import { TERMINAL_GRANTS, type TerminalGrant } from "./grants.js";
import {
  newTerminalRefusal,
  newTerminalVerdict,
  terminalReach,
  terminalGrantRefusal,
  terminalVerdict,
  type TerminalAct,
  type TerminalHold,
} from "./terminalAccess.js";

const NONE: TerminalHold = { reach: false, let: false };
const OWN: TerminalHold = { reach: true, let: false };
const LET: TerminalHold = { reach: true, let: true };

/** Every set of a terminal's grants. */
const SETS: readonly (readonly TerminalGrant[])[] = [
  0, 1, 2, 3, 4, 5, 6, 7,
].map((bits) =>
  TERMINAL_GRANTS.filter((_, index) => (bits & (1 << index)) !== 0),
);

function verdict(
  grants: readonly TerminalGrant[],
  act: TerminalAct,
  hold: TerminalHold = NONE,
): string {
  const answer = terminalVerdict(grants, act, hold);
  return answer.kind === "refuse" ? `refuse:${answer.needs}` : answer.kind;
}

describe("terminalVerdict", () => {
  it("reading goes with read, whoever's pane it is", () => {
    for (const grants of SETS.filter((set) => set.includes("read")))
      for (const hold of [NONE, OWN, LET])
        expect(verdict(grants, "read", hold)).toBe("go");
  });

  it("without read, only a pane within the caller's reach is read", () => {
    for (const grants of SETS.filter((set) => !set.includes("read"))) {
      expect(verdict(grants, "read")).toBe("refuse:read");
      expect(verdict(grants, "read", OWN)).toBe("go");
      expect(verdict(grants, "read", LET)).toBe("go");
    }
  });

  it("without type nothing is written and nobody is asked, run or a let pane notwithstanding", () => {
    for (const grants of SETS.filter((set) => !set.includes("type")))
      for (const hold of [NONE, OWN, LET]) {
        expect(verdict(grants, "text", hold)).toBe("refuse:type");
        expect(verdict(grants, "run", hold)).toBe("refuse:type");
      }
  });

  it("with type, text goes; what runs asks, the caller's own pane included", () => {
    for (const grants of [["type"], ["read", "type"]] as const) {
      expect(verdict(grants, "text")).toBe("go");
      expect(verdict(grants, "run")).toBe("ask");
      expect(verdict(grants, "run", OWN)).toBe("ask");
    }
  });

  it("what runs goes unasked with run, or in a pane the person let the caller have", () => {
    expect(verdict(["type", "run"], "run")).toBe("go");
    expect(verdict(["read", "type", "run"], "run", OWN)).toBe("go");
    expect(verdict(["type"], "run", LET)).toBe("go");
  });

  it("type does not let the screen be read, nor read let anything be written", () => {
    expect(verdict(["type", "run"], "read")).toBe("refuse:read");
    expect(verdict(["read"], "text")).toBe("refuse:type");
  });
});

describe("newTerminalVerdict", () => {
  it("a new terminal's command follows the default: refused, asked or run", () => {
    expect(newTerminalVerdict([])).toEqual({ kind: "refuse", needs: "type" });
    expect(newTerminalVerdict(["read", "run"])).toEqual({
      kind: "refuse",
      needs: "type",
    });
    expect(newTerminalVerdict(["read", "type"])).toEqual({ kind: "ask" });
    expect(newTerminalVerdict(["type", "run"])).toEqual({ kind: "go" });
  });
});

describe("what an Agent is told", () => {
  it("the reach says what is missing too, and not a run that does nothing", () => {
    expect(terminalReach([])).toMatch(/何も書き込めない.*画面は読めない/u);
    expect(terminalReach(["run"])).not.toMatch(/確かめずに打てる/u);
    expect(terminalReach(["read", "type", "run"])).not.toMatch(
      /書き込めない|読めない/u,
    );
  });

  it("a refusal names the terminal, the grant, where the person checks it, and what to do", () => {
    const refusal = terminalGrantRefusal(aPageId("r7"), "zsh", "type");
    expect(refusal).toContain("ターミナル r7 (zsh)");
    expect(refusal).toContain("ターミナル「zsh」で");
    expect(refusal).toContain("「文字を打つ」");
    expect(refusal).toContain("ステータスバー");
    expect(refusal).toContain("pane access r7 --type on");
    expect(refusal).toContain("マスターに一度こう頼み");
    expect(terminalGrantRefusal(aPageId("r7"), "zsh", "read")).toContain(
      "画面を読んでいません",
    );
  });

  it("a new terminal's refusal names the setting the person changes", () => {
    const refusal = newTerminalRefusal();
    expect(refusal).toContain(
      settingsPath("General", "エージェントの許可の既定"),
    );
    expect(refusal).toContain("[terminal] agent_access");
    expect(refusal).toContain("何も実行していません");
  });
});
