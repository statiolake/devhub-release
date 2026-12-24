import { describe, expect, it } from "vitest";
import { composerCommands, composerLineOf } from "./composerLine.js";
import { EMPTY_SESSION, type SessionFacts } from "./conversation.js";

const GOALS: SessionFacts = {
  ...EMPTY_SESSION,
  goals: { by: "cli", pause: true, budget: false },
  commands: [
    {
      trigger: "/",
      name: "goal",
      description: "",
      argumentHint: undefined,
      route: "goal",
    },
  ],
};

describe("composerLineOf", () => {
  it("leaves words to the Agent", () => {
    expect(composerLineOf("hello", GOALS, false)).toBeUndefined();
    expect(composerLineOf("say /goal", GOALS, false)).toBeUndefined();
  });

  it("reads a command that takes no words, typed out whole, as that command chosen", () => {
    const model = {
      trigger: "/",
      name: "model",
      description: "",
      argumentHint: undefined,
      route: "model",
    } as const;
    const session = { ...GOALS, commands: [...GOALS.commands, model] };
    for (const images of [false, true])
      expect(composerLineOf(" /model\n", session, images)).toEqual({
        kind: "command",
        command: model,
      });
    expect(composerLineOf("/model opus", session, false)).toBeUndefined();
    expect(composerLineOf("/model", GOALS, false)).toBeUndefined();
  });

  it("reads a goal, where the session has one", () => {
    expect(composerLineOf("/goal ship it", GOALS, false)).toEqual({
      kind: "goal",
      request: { action: "set", objective: "ship it", tokenBudget: undefined },
    });
    expect(composerLineOf("/goal ship it", EMPTY_SESSION, false)).toBe(
      undefined,
    );
  });

  it("says why a goal's line asks for nothing", () => {
    expect(composerLineOf("/goal", GOALS, false)?.kind).toBe("refused");
    expect(composerLineOf("/goal --budget 5 x", GOALS, false)?.kind).toBe(
      "refused",
    );
    expect(composerLineOf("/goal x", GOALS, true)).toEqual({
      kind: "refused",
      reason: "目標には画像を付けられません。",
    });
  });

  it("reads a question on the side in every session, and /btw alone as its pane", () => {
    const read = (line: string) => composerLineOf(line, EMPTY_SESSION, false);
    expect(read("/btw which\nfile?")).toEqual({
      kind: "aside",
      question: "which\nfile?",
    });
    expect(read("/btw ")).toEqual({ kind: "aside", question: undefined });
    expect(read("/btwx which?")).toBeUndefined();
    expect(read("see /btw")).toBeUndefined();
    expect(composerLineOf("/btw x", EMPTY_SESSION, true)?.kind).toBe("refused");
  });

  it("offers DevHub's own command in place of a CLI's of its name", () => {
    const own = composerCommands([]);
    const [mine] = own;
    const theirs = {
      ...mine!,
      description: "theirs",
      route: "message" as const,
    };
    expect(composerCommands([theirs])).toEqual(own);
  });

  it("reads a loop, whatever the Agent", () => {
    expect(composerLineOf("/loop 5m ship it", EMPTY_SESSION, false)).toEqual({
      kind: "loop",
      request: {
        action: "set",
        instruction: "ship it",
        every: 300_000,
        times: undefined,
      },
    });
    expect(composerLineOf("/loop stop", GOALS, false)).toEqual({
      kind: "loop",
      request: { action: "stop" },
    });
    expect(composerLineOf("/loop", EMPTY_SESSION, false)?.kind).toBe("refused");
    expect(composerLineOf("/loop 5m x", EMPTY_SESSION, true)).toEqual({
      kind: "refused",
      reason: "繰り返しには画像を付けられません。",
    });
  });
});
