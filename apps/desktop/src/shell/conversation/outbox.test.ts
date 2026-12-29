/**
 * What the page draws of a message between the key and the conversation's own
 * word of it: the message once, at every step and in every order the answer
 * and the events can come in.
 */

import { aSendingMessage } from "../../model/conversation.testKit";
import { isGoing } from "../../model/conversation";
import { describe, expect, it, vi } from "vitest";
import { applyEvent } from "../../model/transcriptFold";
import type {
  ConversationEvent,
  HeldReceipt,
  PendingMessage,
  SentMessage,
  Transcript,
} from "../../model/conversation";
import { Outbox } from "./outbox";
import { entryEvent, foldedTranscript, user } from "./transcripts.fixture";

const RUNNING: ConversationEvent = {
  type: "state",
  state: { phase: "ready", turn: "running" },
};

function outbox() {
  const asks: {
    readonly message: SentMessage;
    readonly hold: (receipt: HeldReceipt) => void;
    readonly refuse: (error: Error) => void;
  }[] = [];
  const changed = vi.fn();
  const box = new Outbox(
    (message) =>
      new Promise((hold, refuse) => asks.push({ message, hold, refuse })),
    changed,
  );
  return { box, asks, changed };
}

const at = (transcript: Transcript, revision: number, attachment = 0) => ({
  transcript,
  revision,
  attachment,
});

const held = (
  { id, text, images }: SentMessage,
  sending = true,
): PendingMessage => ({
  id,
  text,
  images,
  state: sending
    ? {
        kind: "going" as const,
        writing: false,
        from: { kind: "waiting" as const },
      }
    : { kind: "waiting" as const },
});

const pending = (...messages: PendingMessage[]) =>
  ({ type: "pending", pending: messages }) as const;

const IDLE = foldedTranscript([]);
const words = (transcript: Transcript) =>
  transcript.pending.map((each) => [each.text, isGoing(each)]);

/** The message leaves its field empty. */
const NONE_LEFT = { words: "" };

describe("a message sent from the page", () => {
  it("is drawn at once, on its way to an idle Agent, one behind it waiting", () => {
    const { box, asks, changed } = outbox();
    void box.send("one", [], NONE_LEFT);
    void box.send("two", [], NONE_LEFT);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(asks.map((each) => each.message.text)).toEqual(["one", "two"]);
    expect(words(box.over(at(IDLE, 1)))).toEqual([
      ["one", true],
      ["two", false],
    ]);
  });

  it("waits, as drawn, while a turn runs or another message is held", () => {
    const { box, asks } = outbox();
    void box.send("one", [], NONE_LEFT);
    expect(words(box.over(at(foldedTranscript([RUNNING]), 1)))).toEqual([
      ["one", false],
    ]);
    const other = held({ ...asks[0]!.message, id: "held:x" as never }, false);
    expect(words(box.over(at(foldedTranscript([pending(other)]), 1)))).toEqual([
      ["one", false],
      ["one", false],
    ]);
  });

  it("is the conversation's own from the draw that shows it, and is not drawn again once that is gone", async () => {
    const { box, asks } = outbox();
    const sent = box.send("one", [], NONE_LEFT);
    const { message, hold } = asks[0]!;
    // The event is folded and drawn before the answer is in.
    box.saw(6, [message]);
    const showing = applyEvent(IDLE, pending(held(message)));
    expect(box.over(at(showing, 6))).toBe(showing);
    // Written and echoed, the answer still on its way.
    const echoed = applyEvent(
      applyEvent(showing, pending()),
      entryEvent(user("u1", "one")),
    );
    expect(box.over(at(echoed, 8))).toBe(echoed);
    hold({ revision: 6 });
    await sent;
    expect(box.over(at(echoed, 8))).toBe(echoed);
    box.drew(at(echoed, 8));
    expect(box.asked).toEqual([]);
  });

  it("stays drawn after the answer until the transcript drawn has come as far", async () => {
    const { box, asks } = outbox();
    const sent = box.send("one", [], NONE_LEFT);
    asks[0]!.hold({ revision: 6 });
    await sent;
    box.drew(at(IDLE, 5));
    expect(words(box.over(at(IDLE, 5)))).toEqual([["one", true]]);
    // All of it in one frame: held, written and echoed.
    expect(words(box.over(at(IDLE, 9)))).toEqual([]);
  });

  it("held by the next engine is drawn until the page has attached to it", async () => {
    const { box, asks } = outbox();
    const sent = box.send("one", [], NONE_LEFT);
    asks[0]!.hold({ revision: undefined });
    await sent;
    expect(words(box.over(at(IDLE, 1000)))).toEqual([["one", true]]);
    box.attaching(1);
    // The new engine counts from the start again.
    const next = foldedTranscript([pending(held(asks[0]!.message))]);
    expect(box.over(at(next, 2, 1))).toBe(next);
    expect(words(box.over(at(IDLE, 3, 1)))).toEqual([]);
  });

  it("answered by an engine that then ended does not wait for its revisions from the next", async () => {
    const { box, asks } = outbox();
    const sent = box.send("one", [], NONE_LEFT);
    asks[0]!.hold({ revision: 500 });
    await sent;
    box.attaching(1);
    expect(words(box.over(at(IDLE, 3, 1)))).toEqual([]);
  });

  it("that could not be held is drawn no more, and rejects with why", async () => {
    const { box, asks } = outbox();
    const sent = box.send("one", [], NONE_LEFT);
    void box.send("two", [], NONE_LEFT);
    asks[0]!.refuse(new Error("disk full"));
    await expect(sent).rejects.toThrow("disk full");
    expect(words(box.over(at(IDLE, 1)))).toEqual([["two", true]]);
  });
});

describe("a goal asked for from the page", () => {
  it("is drawn as being sent whatever the Agent does, in no message's way, until it is answered", async () => {
    const { box, asks } = outbox();
    let taken: () => void = () => undefined;
    const goal = box.goal(
      "/goal ship it",
      () => new Promise((r) => (taken = r)),
    );
    void box.send("one", [], NONE_LEFT);
    expect(asks).toHaveLength(1);
    expect(words(box.over(at(IDLE, 1)))).toEqual([
      ["/goal ship it", true],
      ["one", true],
    ]);
    expect(words(box.over(at(foldedTranscript([RUNNING]), 1)))).toEqual([
      ["/goal ship it", true],
      ["one", false],
    ]);
    box.saw(3, []);
    taken();
    await goal;
    // Answered, and drawn on until all the page was told by then is.
    expect(words(box.over(at(IDLE, 2)))).toHaveLength(2);
    expect(words(box.over(at(IDLE, 3)))).toEqual([["one", true]]);
  });

  it("gives way to the line the CLI was written, before it is answered", () => {
    const { box } = outbox();
    void box.goal("/goal ship it", () => new Promise(() => undefined));
    const written = applyEvent(IDLE, {
      type: "sending",
      sending: [aSendingMessage({ text: "/goal ship it" })],
    });
    expect(box.over(at(written, 2))).toBe(written);
    box.drew(at(written, 2));
    expect(box.over(at(IDLE, 4))).toBe(IDLE);
  });
});

describe("what is asked of the session with a control", () => {
  /** An ask main does not answer until told to. */
  const silent = () => {
    let answer: () => void = () => undefined;
    let refuse: (error: Error) => void = () => undefined;
    const ask = () =>
      new Promise<void>((resolve, reject) => {
        answer = resolve;
        refuse = reject;
      });
    return { ask, answer: () => answer(), refuse: (e: Error) => refuse(e) };
  };

  it("is asked from the press until the transcript says for itself, the session's own values as they are", async () => {
    const { box, changed } = outbox();
    const { ask, answer } = silent();
    const asked = box.control("model", ask);
    expect(changed).toHaveBeenCalledOnce();
    const drawn = box.over(at(IDLE, 1));
    expect(drawn.asked).toEqual([{ control: "model" }]);
    expect(drawn.session).toBe(IDLE.session);
    expect(drawn.pending).toBe(IDLE.pending);
    // Main writes it, and the page has been told so by the time it answers.
    const told = applyEvent(IDLE, {
      type: "asked",
      asked: [{ control: "model" }],
    });
    box.saw(2, []);
    answer();
    await asked;
    expect(box.over(at(IDLE, 1)).asked).toEqual([{ control: "model" }]);
    expect(box.over(at(told, 2))).toBe(told);
    box.drew(at(told, 2));
    expect(box.over(at(IDLE, 3))).toBe(IDLE);
  });

  it("is asked no more when it could not be, and whoever asked is told", async () => {
    const { box } = outbox();
    const { ask, refuse } = silent();
    const asked = box.control("stop", ask);
    refuse(new Error("no link"));
    await expect(asked).rejects.toThrow("no link");
    expect(box.over(at(IDLE, 1))).toBe(IDLE);
  });

  it("asked twice, is asked until the last has been", async () => {
    const { box } = outbox();
    const [first, second] = [silent(), silent()];
    const one = box.control("mode", first.ask);
    const two = box.control("mode", second.ask);
    first.answer();
    await one;
    expect(box.over(at(IDLE, 1)).asked).toEqual([{ control: "mode" }]);
    second.answer();
    await two;
    expect(box.over(at(IDLE, 1))).toBe(IDLE);
  });
});

describe("what is done to a message drawn before DevHub holds it", () => {
  it("is done once it does, and not at all to one it could not", async () => {
    const { box, asks } = outbox();
    void box.send("one", [], NONE_LEFT);
    const lost = box.send("two", [], NONE_LEFT).catch(() => undefined);
    const act = vi.fn(() => Promise.resolve());
    const first = box.held(asks[0]!.message.id, act);
    await Promise.resolve();
    expect(act).not.toHaveBeenCalled();
    asks[0]!.hold({ revision: 1 });
    await first;
    expect(act).toHaveBeenCalledOnce();
    const second = box.held(asks[1]!.message.id, act);
    asks[1]!.refuse(new Error("disk full"));
    await lost;
    await second;
    expect(act).toHaveBeenCalledOnce();
    // One the conversation has held all along is done to at once.
    await box.held("held:other" as never, act);
    expect(act).toHaveBeenCalledTimes(2);
  });
});
