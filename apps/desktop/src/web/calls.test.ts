import { wrong } from "../model/fake.testKit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANOTHER_BUILD,
  CALL_KEPT_MS,
  callLimitMs,
  type CallAskWire,
  PHONE_STREAM_CALLS,
  wireParse,
  wireStringify,
} from "../ipc/webWire";
import { PHONE_INTENT_CALLS } from "../ipc/appShell";
import { PHONE_CONVERSATION_CALLS } from "../ipc/conversation";
import { LINK_CALLS } from "../ipc/links";
import type { PhoneCall } from "../ipc/phone";
import { ROW_CALLS } from "../ipc/rows";
import { Calls, type CallTo, WANTED_MS } from "./calls";
import { errorWire } from "../model/failure";
import { Refusal } from "../model/refusal";

type Answer = (
  ask: CallAskWire,
  init: RequestInit,
) => Promise<Response> | Response;

/** What DevHub answers a refused call with: the refusal's wire. */
const refusal = (words: string) => errorWire(new Refusal(words));

const reply = (status: number, body: unknown) =>
  new Response(wireStringify(body), { status });
const value = (of: unknown) => reply(200, { value: of });
const state = (of: string) => reply(200, { state: of });
const lost = () => Promise.reject(new TypeError("Load failed"));
/** Never answers, until the page lets go of it. */
const silent: Answer = (_ask, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () =>
      reject(new DOMException("aborted", "AbortError")),
    );
  });

/** An act. */
const DISPATCH = PHONE_INTENT_CALLS.dispatch;

/** `asked`, with whatever it is given: what a call says is its declaration's. */
const ask = (
  calls: Calls,
  asked: PhoneCall,
  args: readonly unknown[],
  to?: CallTo,
): Promise<unknown> => calls.call(asked, wrong(args), to);

/** Calls, with DevHub's answers in the order they are given; the last goes on. */
function fixture(...answers: Answer[]) {
  const asked: CallAskWire[] = [];
  const signedOut: string[] = [];
  let reopened = () => undefined as void;
  let openWaiters: (() => void)[] = [];
  const link = {
    isOpen: true,
    doubts: 0,
    answers: 0,
    run: "R1",
    stream: "S1",
    open: () =>
      link.isOpen
        ? Promise.resolve()
        : new Promise<void>((resolve) => openWaiters.push(resolve)),
    id: () => Promise.resolve(link.stream),
    doubt: () => {
      link.doubts += 1;
    },
    answered: () => {
      link.answers += 1;
    },
    connect: () => undefined,
    anotherBuilds: 0,
    anotherBuild: () => {
      link.anotherBuilds += 1;
    },
    onReopened: (listener: () => void) => {
      reopened = listener;
      return () => undefined;
    },
  };
  const questions: unknown[] = [];
  const calls = new Calls({
    link,
    onAsked: (request) => questions.push(request),
    onSignedOut: (message) => signedOut.push(message),
    fetch: async (_input, init) => {
      const ask = wireParse(init.body as string) as CallAskWire;
      asked.push(ask);
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      return await answer!(ask, init);
    },
  });
  return {
    calls,
    asked,
    signedOut,
    questions,
    link,
    reopen: () => reopened(),
    comeBack: () => {
      link.isOpen = true;
      for (const resolve of openWaiters) resolve();
      openWaiters = [];
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a call from the page", () => {
  it("is asked under an id of its own, and answered", async () => {
    const { calls, asked } = fixture(() => value(1));
    expect(await ask(calls, DISPATCH, [{ type: "x" }])).toBe(1);
    expect(await ask(calls, DISPATCH, [])).toBe(1);
    expect(asked[0]).toMatchObject({
      call: DISPATCH.channel,
      args: [{ type: "x" }],
    });
    expect(asked[0]?.id).not.toBe(asked[1]?.id);
  });

  it("says what DevHub refused it with, and a sign-in that ended", async () => {
    const { calls, signedOut } = fixture(
      () => reply(403, { error: refusal("できません。") }),
      () => reply(401, { error: refusal("サインインしてください。") }),
    );
    await expect(ask(calls, DISPATCH, [])).rejects.toMatchObject({
      status: 403,
      wire: { code: "request_refused", detail: "できません。" },
    });
    await expect(ask(calls, DISPATCH, [])).rejects.toMatchObject({
      status: 401,
    });
    expect(signedOut).toEqual(["サインインしてください。"]);
  });

  it("waits as long as DevHub is at work on it, asking only for what became of it", async () => {
    const { calls, asked } = fixture(
      () => state("working"),
      () => state("working"),
      () => value("done"),
    );
    expect(await ask(calls, ROW_CALLS.closeWorkspace, ["W"])).toBe("done");
    const [first, ...rest] = asked;
    expect(rest).toEqual([{ id: first?.id }, { id: first?.id }]);
  });

  it("lost on the way is asked about, and sent again only if DevHub never had it", async () => {
    const had = fixture(lost, () => value("once"));
    expect(await ask(had.calls, DISPATCH, ["x"])).toBe("once");
    expect(had.asked[1]).toEqual({ id: had.asked[0]?.id });
    expect(had.link.doubts).toBe(1);
    expect(had.link.answers).toBe(1);

    const hadNot = fixture(
      lost,
      () => state("never-arrived"),
      () => value("once"),
    );
    expect(await ask(hadNot.calls, DISPATCH, ["x"])).toBe("once");
    expect(hadNot.asked[2]).toEqual(hadNot.asked[0]);
  });

  it("answers with nothing what DevHub answers with nothing, not with null", async () => {
    const { calls, asked } = fixture(() => state("nothing"));
    expect(await ask(calls, DISPATCH, [])).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("takes a server in front of DevHub for silence, not for an answer", async () => {
    const { calls, asked } = fixture(
      () => new Response("Bad Gateway", { status: 502 }),
      () => value(2),
    );
    expect(await ask(calls, DISPATCH, [])).toBe(2);
    expect(asked).toHaveLength(2);
  });

  it("is not waited for longer than it may take", async () => {
    const { calls, asked } = fixture(silent, () => value(3));
    const answered = ask(calls, DISPATCH, []);
    await vi.advanceTimersByTimeAsync(callLimitMs(0) - 1);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answered).toBe(3);
  });

  it("leaves the browser a connection for the stream and one to ask after it, and one that takes long lets the others by", async () => {
    let answer: (value: Response) => void = () => undefined;
    const slow: Answer = () => new Promise((resolve) => (answer = resolve));
    const { calls, asked } = fixture(slow, silent, silent, silent, () =>
      value("mine"),
    );
    void ask(calls, ROW_CALLS.closeWorkspace, ["W"]);
    for (let n = 0; n < 3; n += 1)
      void ask(calls, LINK_CALLS.resolveItemKinds, []);
    const last = ask(calls, PHONE_CONVERSATION_CALLS.profileChoices, []);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(4);
    answer(state("working"));
    expect(await last).toBe("mine");
    // The slow one is asked about again behind it.
    expect(asked[4]).toMatchObject({
      call: PHONE_CONVERSATION_CALLS.profileChoices.channel,
    });
    expect(asked[5]).toEqual({ id: asked[0]?.id });
  });

  it("is asked about at once when the page's stream is a new one", async () => {
    const { calls, asked, reopen, link } = fixture(silent, () => value(4));
    const answered = ask(calls, DISPATCH, []);
    await vi.advanceTimersByTimeAsync(1_000);
    reopen();
    expect(await answered).toBe(4);
    expect(asked).toHaveLength(2);
    // The page let go of it: no sign that the way is broken.
    expect(link.doubts).toBe(0);
  });

  it("with an effect, never sent, waits for the person once it is no longer what they are waiting for", async () => {
    const { calls, asked, link, comeBack } = fixture(
      lost,
      () => state("never-arrived"),
      () => value("stopped"),
    );
    link.isOpen = false;
    const answered = ask(calls, PHONE_CONVERSATION_CALLS.send, ["A1", {}]);
    await vi.advanceTimersByTimeAsync(WANTED_MS - 1);
    expect(calls.waiting()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.waiting()).toMatchObject({
      count: 1,
      summary: "DevHub から応答がありません。",
    });
    comeBack();
    await vi.advanceTimersByTimeAsync(1);
    // Back in touch: it is known not to have arrived, and is not done unasked.
    expect(asked).toHaveLength(2);
    expect(calls.waiting()?.summary).toBe(
      "DevHub に届かなかった操作があります。",
    );
    expect(calls.pending).toBe(true);
    calls.retry();
    expect(await answered).toBe("stopped");
    expect(calls.waiting()).toBeUndefined();
    expect(calls.pending).toBe(false);
  });

  it("the person gives up says that nobody knows whether it was done", async () => {
    const { calls, link } = fixture(lost);
    link.isOpen = false;
    const answered = ask(calls, DISPATCH, []);
    const failed =
      expect(answered).rejects.toThrow(/届いたかどうかは分かりません/u);
    await vi.advanceTimersByTimeAsync(WANTED_MS);
    calls.giveUp();
    await failed;
    expect(calls.waiting()).toBeUndefined();
  });

  it("with an effect is not repeated to a DevHub started since, nor past the time it is known for", async () => {
    const restarted = fixture(lost);
    restarted.link.isOpen = false;
    const first = expect(ask(restarted.calls, DISPATCH, [])).rejects.toThrow(
      /再起動しました/u,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    restarted.link.run = "R2";
    restarted.comeBack();
    await first;
    expect(restarted.asked).toHaveLength(1);

    const old = fixture(lost, () => state("never-arrived"));
    old.link.isOpen = false;
    const second = expect(ask(old.calls, DISPATCH, [])).rejects.toThrow(
      /時間が経ちすぎました/u,
    );
    await vi.advanceTimersByTimeAsync(CALL_KEPT_MS + 1);
    old.comeBack();
    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(old.asked).toHaveLength(2);
  });

  it("that only reads, or is known by a name of its own, is asked again whatever happened", async () => {
    const read = fixture(
      lost,
      () => state("forgotten"),
      () => value("again"),
    );
    expect(await ask(read.calls, LINK_CALLS.resolveItemKinds, [])).toBe(
      "again",
    );
    expect(read.asked[2]).toMatchObject({
      call: LINK_CALLS.resolveItemKinds.channel,
    });
    expect(read.asked[2]?.id).not.toBe(read.asked[0]?.id);
    expect(read.calls.pending).toBe(false);

    const message = fixture(
      lost,
      () => state("never-arrived"),
      () => value("held"),
    );
    message.link.isOpen = false;
    const sent = ask(message.calls, PHONE_CONVERSATION_CALLS.send, ["A1", {}], {
      repeatable: true,
    });
    await vi.advanceTimersByTimeAsync(CALL_KEPT_MS * 2);
    expect(message.calls.waiting()).toBeUndefined();
    message.link.run = "R2";
    message.comeBack();
    expect(await sent).toBe("held");
  });

  it("that DevHub keeps not answering is said, though it is there", async () => {
    const { calls } = fixture(lost);
    void ask(calls, LINK_CALLS.resolveItemKinds, []);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.waiting()).toMatchObject({
      count: 1,
      detail: "DevHub に接続できません。",
    });
  });

  it("whose answer is lost each time is said, though DevHub answers what became of it", async () => {
    const read = LINK_CALLS.resolveItemKinds;
    const { calls } = fixture(
      lost,
      () => state("forgotten"),
      lost,
      () => state("forgotten"),
      lost,
      () => value(1),
    );
    const answer = ask(calls, read, []);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.waiting()).toMatchObject({ count: 1 });
    calls.retry();
    expect(await answer).toBe(1);
  });

  it("that a line which keeps breaking loses is not said to be DevHub's silence", async () => {
    const { calls, asked, reopen } = fixture(lost);
    void ask(calls, LINK_CALLS.resolveItemKinds, []);
    for (let breaks = 0; breaks < 10; breaks += 1) {
      await vi.advanceTimersByTimeAsync(3_000);
      reopen();
      expect(calls.waiting()).toBeUndefined();
    }
    expect(asked.length).toBeGreaterThan(10);
  });

  it("a DevHub of another build does not look at fails with its words, and a read waits for the page to begin again", async () => {
    const { calls, link } = fixture(() =>
      reply(ANOTHER_BUILD, { error: refusal("版が違います。") }),
    );
    await expect(ask(calls, DISPATCH, [])).rejects.toMatchObject({
      status: ANOTHER_BUILD,
      wire: { detail: "版が違います。" },
    });
    expect(link.anotherBuilds).toBe(1);
    const answered = vi.fn();
    const read = LINK_CALLS.resolveItemKinds;
    void ask(calls, read, []).then(answered, answered);
    void ask(calls, PHONE_STREAM_CALLS.streamAlive, [], { stream: "S1" }).then(
      answered,
      answered,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(answered).not.toHaveBeenCalled();
    expect(link.anotherBuilds).toBe(3);
    // Nothing the person asked for waits: the page may begin again.
    expect(calls.pending).toBe(false);
  });

  it("of a stream that is gone goes with it", async () => {
    const settled = vi.fn();
    const gone = fixture(() => reply(409, { error: refusal("not open") }));
    void ask(gone.calls, PHONE_STREAM_CALLS.attach, ["A1"], {
      stream: "S1",
    }).then(settled, settled);
    await vi.advanceTimersByTimeAsync(1);
    expect(gone.link.doubts).toBe(1);

    const cut = fixture(silent);
    void ask(cut.calls, PHONE_STREAM_CALLS.attach, ["A1"], {
      stream: "S1",
    }).then(settled, settled);
    await vi.advanceTimersByTimeAsync(1);
    cut.link.stream = "S2";
    cut.reopen();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).not.toHaveBeenCalled();
    expect(cut.asked).toHaveLength(1);
  });
});
