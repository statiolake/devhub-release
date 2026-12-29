import { nextMoment } from "../model/waiting.testKit";
import { anAgentId } from "../model/ids.testKit";
import { describe, expect, it, vi } from "vitest";
import type {
  ConversationAttachment,
  ConversationEventBatch,
} from "../ipc/conversation";
import { PHONE_PAGE_CALLS, PHONE_STREAM_CALLS } from "../ipc/webWire";
import type { ConversationEvent } from "../model/conversation";
import type { Transport } from "./calls";
import { BREAKS_BEFORE_SAID, followConversations } from "./conversations";
import type { PushStream } from "./link";
import { entryId } from "../model/conversation";
import { aNoticeEntry } from "../model/conversation.testKit";
const event = (name: string) =>
  ({ type: "withheld", withheld: name }) satisfies ConversationEvent;
const entry = (id: string) => aNoticeEntry({ id: entryId(id) });

/** DevHub, as the page reaches it: each question waits until it is answered. */
function devhub() {
  const calls: {
    readonly name: string;
    readonly args: readonly unknown[];
    readonly stream: string | undefined;
    readonly answer: (value: unknown) => void;
    readonly fail: (error: Error) => void;
  }[] = [];
  const transport: Transport = {
    call: (asked, args, to) =>
      new Promise((answer, fail) => {
        calls.push({
          name: asked.channel,
          args,
          stream: to?.stream,
          answer: answer as (value: unknown) => void,
          fail,
        });
      }),
  };
  const listeners = new Map<string, (payload: unknown) => void>();
  const reopened: (() => unknown)[] = [];
  let streams = 1;
  const hear: PushStream["on"] = (channel, listener) => {
    listeners.set(channel, listener);
    return () => listeners.delete(channel);
  };
  const stream: PushStream = {
    id: () => Promise.resolve(`S${String(streams)}`),
    on: hear,
    onState: hear,
    onReopened: (listener) => {
      reopened.push(listener);
      return () => undefined;
    },
  };
  const left: string[] = [];
  /** What is said to the person now. */
  const said = new Set<string>();
  const conversations = followConversations({
    transport,
    stream,
    draft: {
      told: () => undefined,
      given: (_agentId, draft) => draft,
      left: (agentId) => left.push(agentId),
    },
    say: (message, during) => {
      said.add(message);
      void during?.then(() => said.delete(message));
    },
  });
  /** The last question, once it is asked. */
  const asked = async (count: number) => {
    await vi.waitFor(() => expect(calls).toHaveLength(count));
    return calls[count - 1]!;
  };
  return {
    conversations,
    calls,
    asked,
    left,
    said,
    push: (...batch: ConversationEventBatch) =>
      listeners.get("conversation.events")?.(batch),
    restarted: () => listeners.get("conversation.restarted")?.(null),
    reopen: () => {
      streams += 1;
      return Promise.all(reopened.map((each) => each()));
    },
  };
}

/** A pane of `agentId`, as `ConversationPane` attaches. */
function pane(
  { conversations }: Pick<ReturnType<typeof devhub>, "conversations">,
  agentId = anAgentId("A1"),
) {
  const heard: number[] = [];
  const attachments: (ConversationAttachment | Error)[] = [];
  let shown = true;
  const attach = () => {
    void conversations
      .attach(
        agentId,
        (revision) => heard.push(revision),
        () => {
          void conversations.detach(agentId);
          attach();
        },
      )
      .then(
        (attachment) => shown && attachments.push(attachment),
        (error: Error) => shown && attachments.push(error),
      );
  };
  attach();
  return {
    heard,
    attachments,
    /** The entries it draws. */
    drawn: () => {
      const last = attachments.at(-1);
      if (last === undefined || last instanceof Error) return last;
      return last.transcript.entries.map(({ id }) => id);
    },
    leave: () => {
      shown = false;
      return conversations.detach(agentId);
    },
    attach,
  };
}

const anew = (revision: number, ids: string[], rest: object = {}) => ({
  kind: "anew",
  run: "R1",
  revision,
  transcript: { entries: ids.map(entry), restoring: false },
  draft: "",
  ...rest,
});

/** That there are entries before these, in `parts`. */
const earlier = (parts: number, id = "E1") => ({ earlier: { id, parts } });

describe("a pane that opens", () => {
  it("attaches over the page's stream, and is handed its Agent's events", async () => {
    const main = devhub();
    const { heard, attachments, drawn } = pane(main);
    const { name, args, stream, answer } = await main.asked(1);
    expect([name, args, stream]).toEqual([
      PHONE_STREAM_CALLS.attach.channel,
      ["A1", {}],
      "S1",
    ]);
    // Said before the answer: after what it answers.
    main.push([anAgentId("A1"), 2, event("a")]);
    expect(heard).toEqual([]);
    answer(anew(1, ["a"]));
    await nextMoment();
    expect(drawn()).toEqual(["a"]);
    main.push(
      [anAgentId("A1"), 3, event("b")],
      [anAgentId("A9"), 4, event("c")],
    );
    expect(heard).toEqual([2, 3]);
    expect(attachments).toHaveLength(1);
  });

  it("says the entry it opens on when that is not the end", async () => {
    const { conversations, asked } = devhub();
    void conversations.attach(anAgentId("A1"), vi.fn(), vi.fn(), "e9");
    expect((await asked(1)).args).toEqual(["A1", { opensAt: "e9" }]);
  });

  it("is given the end, still being read, and then all of it, with what came meanwhile", async () => {
    const main = devhub();
    const { heard, attachments, drawn } = pane(main);
    const end = anew(5, ["y", "z"], earlier(3));
    (await main.asked(1)).answer(end);
    // Two at once, and the next when one is there.
    const second = await main.asked(3);
    const [, first] = main.calls;
    expect([first, second].map((each) => [each?.name, each?.args])).toEqual([
      [PHONE_PAGE_CALLS.earlier.channel, ["E1", 0]],
      [PHONE_PAGE_CALLS.earlier.channel, ["E1", 1]],
    ]);
    expect(second.stream).toBeUndefined();
    expect(attachments).toMatchObject([
      { partial: true, transcript: { entries: [{ id: "y" }, { id: "z" }] } },
    ]);
    main.push([anAgentId("A1"), 6, event("a")]);
    second.answer([entry("w")]);
    const third = await main.asked(4);
    expect(third.args).toEqual(["E1", 2]);
    third.answer([entry("x")]);
    await nextMoment();
    expect(attachments).toHaveLength(1);
    first!.answer([entry("u"), entry("v")]);
    await nextMoment();
    expect(drawn()).toEqual(["u", "v", "w", "x", "y", "z"]);
    expect(attachments).toMatchObject([
      {},
      { transcript: { restoring: false } },
    ]);
    // The entries it has are the same ones: they are not drawn again.
    const [, whole] = attachments as ConversationAttachment[];
    expect(whole!.transcript.entries.at(-1)).toBe(
      end.transcript.entries.at(-1),
    );
    main.push([anAgentId("A1"), 7, event("b")]);
    expect(heard).toEqual([6, 7]);
    expect(main.calls).toHaveLength(4);
  });

  it("says why when the rest cannot be read, and reads it when the person asks again", async () => {
    const main = devhub();
    const { attachments, drawn, attach } = pane(main);
    (await main.asked(1)).answer(anew(5, ["z"], earlier(1)));
    (await main.asked(2)).fail(new Error("gone"));
    await nextMoment();
    expect(attachments.at(-1)).toEqual(new Error("gone"));
    expect(main.left).toEqual([]);
    attach();
    (await main.asked(3)).answer(anew(6, ["y", "z"]));
    await nextMoment();
    expect(drawn()).toEqual(["y", "z"]);
  });

  it("is read anew when DevHub does not have the rest any more", async () => {
    const main = devhub();
    const { heard, attachments, drawn } = pane(main);
    (await main.asked(1)).answer(anew(5, ["y"], earlier(1)));
    const gone = await main.asked(2);
    main.push([anAgentId("A1"), 6, event("a")]);
    gone.answer(null);
    const again = await main.asked(3);
    expect([again.name, again.args]).toEqual([
      PHONE_STREAM_CALLS.attach.channel,
      ["A1", {}],
    ]);
    again.answer(anew(6, ["y", "z"], earlier(1, "E2")));
    const part = await main.asked(4);
    expect(part.args).toEqual(["E2", 0]);
    part.answer([entry("x")]);
    await nextMoment();
    expect(drawn()).toEqual(["x", "y", "z"]);
    expect(attachments).toHaveLength(2);
    expect(heard).toEqual([]);
  });
});

describe("a pane whose stream is lost while the parts are read", () => {
  /** A pane that has the end, up to event 6, and the second of two parts. */
  async function reading(main: ReturnType<typeof devhub>) {
    const shown = pane(main);
    (await main.asked(1)).answer(anew(5, ["z"], earlier(2)));
    (await main.asked(3)).answer([entry("y")]);
    main.push([anAgentId("A1"), 6, event("a")]);
    await nextMoment();
    return { ...shown, first: main.calls[1]! };
  }

  it("keeps those it has, waits for the others, and is given what came since after them", async () => {
    const main = devhub();
    const { first, heard, attachments, drawn } = await reading(main);
    const current = vi.fn();
    void main.reopen().then(current);
    const since = await main.asked(4);
    expect([since.args, since.stream]).toEqual([
      ["A1", { held: { run: "R1", revision: 6 } }],
      "S2",
    ]);
    main.push([anAgentId("A1"), 8, event("c")]);
    since.answer({ kind: "rest", events: [["A1", 7, event("b")]] });
    await nextMoment();
    expect([attachments.length, heard]).toEqual([1, []]);
    expect(current).not.toHaveBeenCalled();
    // `calls.ts` asks for a part again until it is there.
    first.answer([entry("x")]);
    await nextMoment();
    expect(drawn()).toEqual(["x", "y", "z"]);
    expect(attachments).toHaveLength(2);
    expect(heard).toEqual([6, 7, 8]);
    expect(current).toHaveBeenCalled();
    expect(main.calls).toHaveLength(4);
  });

  it("draws all of it before it is told what came since, when that takes longer", async () => {
    const main = devhub();
    const { first, heard, drawn } = await reading(main);
    const current = vi.fn();
    void main.reopen().then(current);
    const since = await main.asked(4);
    first.answer([entry("x")]);
    await nextMoment();
    expect(drawn()).toEqual(["x", "y", "z"]);
    expect(heard).toEqual([6]);
    expect(current).not.toHaveBeenCalled();
    since.answer({ kind: "rest", events: [["A1", 7, event("b")]] });
    await nextMoment();
    expect(heard).toEqual([6, 7]);
    expect(current).toHaveBeenCalled();
  });

  it("puts nothing of one conversation together with another", async () => {
    const main = devhub();
    const { first, heard, drawn } = await reading(main);
    void main.reopen();
    (await main.asked(4)).answer(
      anew(1, ["n"], { run: "R2", ...earlier(1, "E2") }),
    );
    const other = await main.asked(5);
    first.answer([entry("x")]);
    main.push([anAgentId("A1"), 2, event("d")]);
    await nextMoment();
    expect(drawn()).toEqual(["z"]);
    other.answer([entry("m")]);
    await nextMoment();
    expect(drawn()).toEqual(["m", "n"]);
    expect(heard).toEqual([2]);
  });

  it("says why it takes long once that has happened often, until it is read", async () => {
    const main = devhub();
    const { first } = await reading(main);
    for (let breaks = 1; breaks <= BREAKS_BEFORE_SAID; breaks += 1) {
      expect(main.said.size).toBe(0);
      void main.reopen();
      (await main.asked(3 + breaks)).answer({ kind: "rest", events: [] });
      await nextMoment();
    }
    expect([...main.said]).toEqual([
      expect.stringContaining("通信が何度も途切れているため"),
    ]);
    first.answer([entry("x")]);
    await nextMoment();
    expect(main.said.size).toBe(0);
  });
});

describe("a pane whose stream was lost", () => {
  /** A pane that has all of a conversation up to event 5. */
  async function open(main: ReturnType<typeof devhub>) {
    const shown = pane(main);
    (await main.asked(1)).answer(anew(4, ["a"]));
    await nextMoment();
    main.push([anAgentId("A1"), 5, event("a")]);
    return shown;
  }

  it("is given only what came since, and keeps what it draws", async () => {
    const main = devhub();
    const { heard, attachments } = await open(main);
    const current = vi.fn();
    void main.reopen().then(current);
    const { args, stream, answer } = await main.asked(2);
    expect([args, stream]).toEqual([
      ["A1", { held: { run: "R1", revision: 5 } }],
      "S2",
    ]);
    // On the new stream already, and after what the answer has.
    main.push([anAgentId("A1"), 7, event("c")]);
    expect(current).not.toHaveBeenCalled();
    answer({ kind: "rest", events: [["A1", 6, event("b")]] });
    await nextMoment();
    expect(current).toHaveBeenCalled();
    expect(heard).toEqual([5, 6, 7]);
    expect(attachments).toHaveLength(1);
    // And from there the next time.
    void main.reopen();
    expect((await main.asked(3)).args[1]).toEqual({
      held: { run: "R1", revision: 7 },
    });
  });

  it("draws what it had until all of the conversation is there anew", async () => {
    const main = devhub();
    const { heard, attachments, drawn } = await open(main);
    const current = vi.fn();
    void main.reopen().then(current);
    (await main.asked(2)).answer(
      anew(2, ["y", "z"], { run: "R2", ...earlier(1) }),
    );
    const rest = await main.asked(3);
    expect(attachments).toHaveLength(1);
    expect(current).not.toHaveBeenCalled();
    main.push([anAgentId("A1"), 3, event("d")]);
    rest.answer([entry("x")]);
    await nextMoment();
    expect(drawn()).toEqual(["x", "y", "z"]);
    expect(heard).toEqual([5, 3]);
    expect(current).toHaveBeenCalled();
    main.restarted();
    expect((await main.asked(4)).args[1]).toEqual({
      held: { run: "R2", revision: 3 },
    });
  });

  it("drops what it asked of the stream before, whenever that is answered", async () => {
    const main = devhub();
    const { heard, attachments } = await open(main);
    void main.reopen();
    const lost = await main.asked(2);
    void main.reopen();
    const asked = await main.asked(3);
    lost.answer({ kind: "rest", events: [["A1", 6, event("b")]] });
    await nextMoment();
    expect(heard).toEqual([5]);
    asked.answer({ kind: "rest", events: [["A1", 6, event("b")]] });
    await nextMoment();
    expect(heard).toEqual([5, 6]);
    expect(attachments).toHaveLength(1);
  });

  it("attaches afresh when an event was missing: it claims nothing after it", async () => {
    const main = devhub();
    const { heard } = await open(main);
    main.push([anAgentId("A1"), 9, event("x")]);
    expect(heard).toEqual([5, 9]);
    void main.reopen();
    expect((await main.asked(2)).args).toEqual(["A1", {}]);
  });

  it("says why when it cannot be gone on with, and is current: it says so itself", async () => {
    const main = devhub();
    const { attachments } = await open(main);
    const current = main.reopen();
    (await main.asked(2)).fail(new Error("no such Agent"));
    await current;
    await nextMoment();
    expect(attachments.at(-1)).toEqual(new Error("no such Agent"));
    // Another stream may be all it takes.
    void main.reopen();
    expect((await main.asked(3)).args).toEqual(["A1", {}]);
  });
});

describe("a pane that lets go", () => {
  it("is waited for no more", async () => {
    const main = devhub();
    const first = pane(main, anAgentId("A1"));
    const second = pane(main, anAgentId("A2"));
    (await main.asked(2)).answer(anew(1, []));
    main.calls[0]!.answer(anew(1, []));
    await nextMoment();
    let current = false;
    void main.reopen().then(() => (current = true));
    (await main.asked(4)).answer({ kind: "rest", events: [] });
    await nextMoment();
    expect(current).toBe(false);
    void (main.calls[2]!.args[0] === "A1" ? first : second).leave();
    await vi.waitFor(() => expect(current).toBe(true));
  });

  it("and takes it up in the same breath follows it still, whichever request is slower", async () => {
    const main = devhub();
    const { leave, attach } = pane(main);
    (await main.asked(1)).answer(anew(1, []));
    await nextMoment();
    const left = leave();
    attach();
    await left;
    (await main.asked(2)).answer(anew(1, []));
    await nextMoment();
    expect(main.calls.map(({ name }) => name)).toEqual([
      PHONE_STREAM_CALLS.attach.channel,
      PHONE_STREAM_CALLS.attach.channel,
    ]);
    expect(main.left).toEqual([]);
    void leave();
    expect((await main.asked(3)).name).toBe(PHONE_STREAM_CALLS.detach.channel);
    expect(main.left).toEqual(["A1"]);
  });

  it("asks nothing of a stream that is gone", async () => {
    const main = devhub();
    pane(main);
    const first = await main.asked(1);
    // Waits for the one before it, and then its stream is another.
    void main.conversations.attach(anAgentId("A1"), vi.fn(), vi.fn());
    await nextMoment();
    void main.reopen();
    first.answer(anew(1, []));
    await nextMoment();
    expect(main.calls).toHaveLength(1);
  });
});
