import { describe, expect, it } from "vitest";
import {
  DROP_REASONS,
  type EntryId,
  type TranscriptEntry,
} from "./conversation.js";
import { droppedByBug, wordsAfterTold } from "./turns.js";

describe("which dropped messages are DevHub's bug", () => {
  it("is a refused start and a message passed over, never someone's restart, rewind, resume or reload, nor a refused steer", () => {
    expect(DROP_REASONS.filter(droppedByBug)).toEqual([
      "start_refused",
      "passed_over",
    ]);
  });
});

describe("the turn that took words told an agent (wordsAfterTold, #205)", () => {
  const id = (one: string) => one as EntryId;
  const user = (text: string): TranscriptEntry => ({
    kind: "user",
    id: id(text),
    parent: null,
    text,
    images: [],
    origin: "event",
    rewindable: false,
  });
  const said = (markdown: string): TranscriptEntry => ({
    kind: "assistant",
    id: id(markdown),
    parent: null,
    blocks: [{ kind: "text", markdown }],
    streaming: false,
  });
  const ended: TranscriptEntry = {
    kind: "turn-end",
    id: id("end"),
    outcome: "completed",
    detail: undefined,
    usage: undefined,
    durationMs: undefined,
    limit: undefined,
    answers: [],
  };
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

  it("carries what the agent did after the words, to the end of the conversation: what it was told since, its words, each call with how it went, a failure — never a subagent's (statiolake/devhub#253)", () => {
    const tool = (
      command: string,
      status: "succeeded" | "failed",
      parent: string | null = null,
    ) =>
      ({
        kind: "tool",
        id: id(`t-${command}`),
        parent,
        tool: "Bash",
        title: `Bash: ${command}`,
        input: { command },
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
      }) as unknown as TranscriptEntry;
    const entries = [
      user("前の話"),
      said("前の返事"),
      ended,
      user(told),
      tool("devhub --tell agent read abc", "succeeded"),
      said("メンバーは待っている"),
      tool("devhub --tell task gate new", "failed"),
      tool("ls", "succeeded", "sub-1"),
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
