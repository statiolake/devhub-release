import {
  aUserEntry,
  anAssistantEntry,
  aTurnEndEntry,
} from "./conversation.testKit.js";
import { describe, expect, it } from "vitest";
import {
  toolEntry,
  type EntryId,
  type TranscriptEntry,
} from "./conversation.js";
import { noAnswer, wordsAfterTold } from "./turns.js";

describe("the turn that took words told an agent (wordsAfterTold)", () => {
  const id = (one: string) => one as EntryId;
  const user = (text: string): TranscriptEntry =>
    aUserEntry({ id: id(text), text, origin: "event", rewindable: false });
  const said = (markdown: string): TranscriptEntry =>
    anAssistantEntry({
      id: id(markdown),
      blocks: [{ kind: "text", markdown }],
    });
  const ended: TranscriptEntry = aTurnEndEntry({
    id: id("end"),
    outcome: "completed",
  });
  const told = "%1: 作業が止まっています。次の一手を進めてください。";

  it("is the last words of the turn after the last message carrying its first line, wrapped or not, never a later turn's", () => {
    const entries = [
      user("前の話"),
      said("前の返事"),
      ended,
      user(
        `[DevHub] 次の通知です\n%1: 作業が止まっています。次の一手を進めてください。`,
      ),
      said("見ています"),
      said("権限が足りない"),
      ended,
      user("人の言葉"),
      said("人への返事"),
      ended,
    ];
    expect(wordsAfterTold(entries, told)).toEqual({
      over: true,
      text: "権限が足りない",
      outcome: "completed",
      // What it did since: not cut at the next message (devhub#253).
      did: [
        "[assistant] 見ています",
        "[assistant] 権限が足りない",
        "[user] 人の言葉",
        "[assistant] 人への返事",
      ].join("\n"),
    });
  });

  it("carries what the agent did after the words, to the end of the conversation: what it was told since, its words, each call with how it went, a failure — never a subagent's", () => {
    const tool = (
      command: string,
      status: "succeeded" | "failed",
      parent: EntryId | null = null,
    ) =>
      toolEntry({
        id: id(`t-${command}`),
        parent,
        tool: "Bash",
        title: { verb: "Bash", target: `${command}` },
        input: { command },
        target: { text: command, as: "command" },
        status,
        output:
          status === "failed"
            ? [
                {
                  kind: "command",
                  exitCode: 1,
                  output: "",
                  stderr: "refused: not the leader\nmore",
                  interrupted: false,
                },
              ]
            : undefined,
      });
    const entries = [
      user("前の話"),
      said("前の返事"),
      ended,
      user(told),
      tool("devhub --tell agent read abc", "succeeded"),
      said("メンバーは待っている"),
      tool("devhub --tell task gate new", "failed"),
      tool("ls", "succeeded", id("sub-1")),
      said("ゲートを作れなかった"),
      ended,
      user("リーダーより: 進めて"),
      said("進めます"),
    ];
    expect(wordsAfterTold(entries, told)).toMatchObject({
      over: true,
      text: "ゲートを作れなかった",
      did: [
        "[tool] devhub --tell agent read abc (succeeded)",
        "[assistant] メンバーは待っている",
        "[tool] devhub --tell task gate new (failed: refused: not the leader)",
        "[assistant] ゲートを作れなかった",
        "[user] リーダーより: 進めて",
        "[assistant] 進めます",
      ].join("\n"),
    });
    // Nothing after the words: no account.
    expect(wordsAfterTold([user(told)], told)).not.toHaveProperty("did");
  });

  it("is not over while no turn after it has ended; nothing said, over with no words; undefined where no message carries it", () => {
    expect(wordsAfterTold([user(told)], told)).toEqual({
      over: false,
      text: undefined,
    });
    expect(wordsAfterTold([user(told), ended], told)).toMatchObject({
      over: true,
      text: undefined,
    });
    expect(wordsAfterTold([user("別の話"), said("x"), ended], told)).toBe(
      undefined,
    );
    expect(wordsAfterTold([user("x")], "\n  \n")).toBe(undefined);
  });
});

describe("why words told will have no answer (noAnswer)", () => {
  const broken = {
    state: {
      phase: "broken",
      failure: { code: "refused", detail: "no such model" },
    },
    dropped: [],
  } as const;
  const ready = { state: { phase: "ready", turn: "none" } } as const;
  const lost = [{ send: "one", reason: "cli_gone" }] as const;
  const open = { over: false, text: "half" };

  it("is a conversation that broke with its turn open, not one that broke after it completed", () => {
    expect(noAnswer(broken, { send: "one" }, open)?.message).toContain(
      "no such model",
    );
    expect(
      noAnswer(
        broken,
        { send: "one" },
        { over: true, text: "done", outcome: "completed" },
      ),
    ).toBeUndefined();
  });

  it("is the drop of the message itself, or of any where none is named; and a turn cut short", () => {
    const dropped = { ...ready, dropped: lost };
    expect(noAnswer(dropped, { send: "one" }, open)).toBeDefined();
    expect(noAnswer(dropped, { send: "two" }, open)).toBeUndefined();
    expect(noAnswer(dropped, undefined, undefined)).toBeDefined();
    expect(
      noAnswer({ ...ready, dropped: [] }, undefined, {
        over: true,
        text: undefined,
        outcome: "interrupted",
      })?.message,
    ).toBe("its turn ended interrupted");
  });
});
