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
  const told =
    "システム通知: %1「A」: 止まっています。\n(12:00 UTC に DevHub で読んだ)";

  it("is the last words of the turn after the last message carrying its first line, wrapped or not, never a later turn's", () => {
    const entries = [
      user("前の話"),
      said("前の返事"),
      ended,
      user(`[DevHub] 次の通知です\n%1「A」: 止まっています。`),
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
    });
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
