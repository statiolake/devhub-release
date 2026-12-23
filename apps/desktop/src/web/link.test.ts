import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECTION_CALLS } from "../ipc/appShell";
import { PAGE_CALLS } from "../ipc/page";
import {
  STREAM_ALIVE,
  STREAM_HEARTBEAT_MS,
  wireStringify,
} from "../ipc/webWire";
import {
  Link,
  OPEN_MS,
  SAID_WHY_AFTER_MS,
  SILENCE_MS,
  type LinkStream,
  WORD_MS,
} from "./link";
import type { StartStanding, StreamAsked } from "./pageStart";

const settle = () => vi.advanceTimersByTimeAsync(0);
/** The same after a timer of the link's: one it sets for "at once" is a millisecond later on the fake clock. */
const settleAfterTimer = () => vi.advanceTimersByTimeAsync(1);

/** A link, and DevHub's side of it. */
function fixture() {
  const sources: (LinkStream & { closed: boolean })[] = [];
  /** What the page said it has, by stream. */
  const had: (readonly string[])[] = [];
  const questions: [string, string][] = [];
  const signedOut: string[] = [];
  const phone = {
    visible: true,
    standing: { kind: "signed-in" } as StartStanding,
    asked: { kind: "said" } as StreamAsked,
    tookMs: 40,
  };
  let checks = 0;
  /** What was asked of DevHub, and is called off. */
  const calledOff: AbortSignal[] = [];
  const link = new Link({
    open: (has) => {
      had.push(has);
      const source = {
        onmessage: null,
        onerror: null,
        closed: false,
        close() {
          this.closed = true;
        },
      };
      sources.push(source);
      return source;
    },
    check: () => {
      checks += 1;
      return Promise.resolve(phone.standing);
    },
    ask: async (id, question, signal) => {
      questions.push([id, question]);
      calledOff.push(signal);
      await new Promise((resolve) => setTimeout(resolve, phone.tookMs));
      return { answer: phone.asked, tookMs: phone.tookMs };
    },
    onSignedOut: (message) => signedOut.push(message),
    visible: () => phone.visible,
  });
  const say = (
    channel: string,
    payload: unknown,
    on = sources.at(-1),
    version?: string,
  ) =>
    on?.onmessage?.({
      data: wireStringify({
        channel,
        payload,
        ...(version === undefined ? {} : { version }),
      }),
    });
  return {
    link,
    sources,
    had,
    questions,
    signedOut,
    calledOff,
    phone,
    checks: () => checks,
    say,
    /** The newest stream says how a state stands. */
    stands: (channel: string, value: unknown, version: string) =>
      say(channel, value, undefined, version),
    alive: (answers?: string, run = "R1") =>
      say(STREAM_ALIVE, { run, ...(answers === undefined ? {} : { answers }) }),
    /** The newest stream names itself and has said all it had to. */
    opened: async (id = `S${String(sources.length)}`, run = "R1") => {
      say("stream", id);
      say(STREAM_ALIVE, { run });
      await settle();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the page's way to DevHub", () => {
  it("is current once the stream has said all it had to, and stays so while it is heard", async () => {
    const { link, say, alive, opened } = fixture();
    link.begin();
    expect(link.state().kind).toBe("behind");
    say("stream", "S1");
    await settle();
    expect(link.state().kind).toBe("behind");
    await opened("S1");
    expect(link.state()).toEqual({ kind: "current" });
    for (let beat = 0; beat < 5; beat += 1) {
      await vi.advanceTimersByTimeAsync(STREAM_HEARTBEAT_MS);
      alive();
    }
    expect(link.state()).toEqual({ kind: "current" });
  });

  it("is behind since it last heard, once the stream is silent for longer than its heartbeat allows, and opens another", async () => {
    const { link, sources, checks, opened } = fixture();
    link.begin();
    await opened();
    const heard = Date.now();
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1);
    expect(link.state()).toEqual({ kind: "current" });
    await vi.advanceTimersByTimeAsync(1);
    expect(link.state()).toEqual({ kind: "behind", since: heard });
    expect(sources[0]?.closed).toBe(true);
    await settleAfterTimer();
    expect(checks()).toBe(1);
    expect(sources).toHaveLength(2);
    await opened();
    expect(link.state()).toEqual({ kind: "current" });
  });

  it("asks at once when the page is shown again, and hears no answer in what was in store", async () => {
    const { link, questions, calledOff, sources, alive, opened } = fixture();
    link.begin();
    await opened();
    link.shown();
    expect(questions).toEqual([["S1", "1"]]);
    expect(link.state().kind).toBe("behind");
    // From before the phone slept: it says nothing of now.
    alive();
    await settle();
    expect(link.state().kind).toBe("behind");
    alive("1");
    await settle();
    expect(link.state()).toEqual({ kind: "current" });
    // What else was asking is called off.
    expect(calledOff[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1);
    expect(sources).toHaveLength(1);
  });

  it("opens another stream as soon as DevHub has answered and its word is not on this one", async () => {
    const { link, phone, checks, sources, alive, opened } = fixture();
    link.begin();
    await opened();
    link.shown();
    await vi.advanceTimersByTimeAsync(phone.tookMs + WORD_MS - 1);
    expect(sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sources[0]?.closed).toBe(true);
    expect(sources).toHaveLength(2);
    // That DevHub is there, and this phone signed in, is known.
    expect(checks()).toBe(0);
    await opened();
    expect(link.state()).toEqual({ kind: "current" });

    // On a slow network the word has as long as the answer took.
    phone.tookMs = 900;
    link.shown();
    await vi.advanceTimersByTimeAsync(900 + 899);
    alive("2");
    await settle();
    expect(link.state()).toEqual({ kind: "current" });
    expect(sources).toHaveLength(2);
  });

  it("asks anew when the page is shown while it is asking: what was asked was asked before that", async () => {
    const { link, phone, questions, calledOff, alive, opened } = fixture();
    phone.tookMs = 8_000;
    link.begin();
    await opened();
    link.shown();
    link.doubt();
    expect(questions).toHaveLength(1);
    link.shown();
    expect(questions).toEqual([
      ["S1", "1"],
      ["S1", "2"],
    ]);
    expect(calledOff.map(({ aborted }) => aborted)).toEqual([true, false]);
    alive("1");
    await settle();
    expect(link.state().kind).toBe("behind");
    alive("2");
    await settle();
    expect(link.state()).toEqual({ kind: "current" });
  });

  it("lets go at once of a stream DevHub no longer has", async () => {
    const { link, phone, sources, opened } = fixture();
    link.begin();
    await opened();
    phone.asked = { kind: "gone" };
    link.doubt();
    await vi.advanceTimersByTimeAsync(phone.tookMs);
    expect(sources[0]?.closed).toBe(true);
    expect(sources).toHaveLength(2);
  });

  it("ends when the answer is that the sign-in has", async () => {
    const { link, phone, sources, signedOut, opened } = fixture();
    link.begin();
    await opened();
    phone.asked = { kind: "signed-out", message: "期限が切れました。" };
    link.shown();
    await vi.advanceTimersByTimeAsync(phone.tookMs);
    expect(signedOut).toEqual(["期限が切れました。"]);
    expect(sources[0]?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sources).toHaveLength(1);
  });

  it("is current again only when what followed the old stream has been read again", async () => {
    const { link, opened, sources } = fixture();
    let read = () => undefined as void;
    let reopened = 0;
    link.onReopened(() => {
      reopened += 1;
      return new Promise<void>((resolve) => (read = resolve));
    });
    link.begin();
    await opened();
    expect(reopened).toBe(0);
    sources[0]?.onerror?.();
    await settle();
    await opened();
    expect(reopened).toBe(1);
    expect(link.state().kind).toBe("behind");
    read();
    await settle();
    expect(link.state()).toEqual({ kind: "current" });
  });

  it("says why once it has lasted, keeps trying, and tries at once when told to", async () => {
    const { link, phone, checks, opened } = fixture();
    link.begin();
    await opened();
    const away = { kind: "unreachable", message: "圏外です。" } as const;
    phone.standing = away;
    phone.asked = away;
    const since = Date.now();
    link.doubt();
    await vi.advanceTimersByTimeAsync(SAID_WHY_AFTER_MS - 1);
    expect(link.state()).toEqual({ kind: "behind", since });
    await vi.advanceTimersByTimeAsync(1);
    expect(link.state()).toEqual({
      kind: "behind",
      since,
      reason: "圏外です。",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const tried = checks();
    expect(tried).toBeGreaterThan(4);
    expect(tried).toBeLessThan(12);
    link.connect();
    expect(checks()).toBe(tried + 1);
    expect(link.state()).toEqual({ kind: "behind", since });
  });

  it("does not wait for its next try once DevHub has answered a call, nor try more often for one that was not", async () => {
    const { link, phone, checks, sources, opened } = fixture();
    link.begin();
    await opened();
    link.answered();
    expect(checks()).toBe(0);
    phone.standing = { kind: "unreachable", message: "圏外です。" };
    sources[0]?.onerror?.();
    await vi.advanceTimersByTimeAsync(7_000);
    const tried = checks();
    for (let missed = 0; missed < 5; missed += 1) link.doubt();
    await settle();
    expect(checks()).toBe(tried);
    phone.standing = { kind: "signed-in" };
    link.answered();
    await settle();
    expect(checks()).toBe(tried + 1);
    await opened();
    expect(link.state()).toEqual({ kind: "current" });
  });

  it("does not try behind a dark screen, and does as it is lit", async () => {
    const { link, phone, checks, opened } = fixture();
    link.begin();
    await opened();
    phone.visible = false;
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 60_000);
    expect(checks()).toBe(0);
    phone.visible = true;
    link.shown();
    expect(checks()).toBe(1);
  });

  it("gives up a stream that is opened and says nothing: soon, once DevHub has answered, and later each time", async () => {
    const { link, sources } = fixture();
    link.begin();
    await vi.advanceTimersByTimeAsync(Math.max(...OPEN_MS) - 1);
    expect(sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sources[0]?.closed).toBe(true);
    await settleAfterTimer();
    expect(sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(OPEN_MS[1]);
    expect(sources[1]?.closed).toBe(true);
  });

  it("knows a DevHub that was started again, whose page this is not", async () => {
    const { link, sources, opened } = fixture();
    link.begin();
    await opened("S1", "R1");
    const since = Date.now();
    sources[0]?.onerror?.();
    await settle();
    await opened("S2", "R2");
    expect(link.state()).toEqual({
      kind: "replaced",
      since,
      anotherBuild: false,
    });
    expect(link.run).toBe("R2");
  });

  it.each(["the stream lost", "a question about it", "a call"])(
    "knows by %s that DevHub is another build, and asks it nothing more",
    async (by) => {
      const { link, phone, sources, questions, checks, signedOut, opened } =
        fixture();
      link.begin();
      await opened();
      const since = Date.now();
      const another = { kind: "another-build", message: "版が違います。" };
      phone.standing = another as StartStanding;
      phone.asked = another as StreamAsked;
      if (by === "a call") link.anotherBuild();
      else if (by === "the stream lost") sources[0]?.onerror?.();
      else link.doubt();
      await vi.advanceTimersByTimeAsync(phone.tookMs);
      expect(link.state()).toEqual({
        kind: "replaced",
        since,
        anotherBuild: true,
      });
      // What waits for DevHub is let go on, to be told so by it.
      await link.open();
      const before = [checks(), questions.length, sources.length];
      link.shown();
      link.doubt();
      link.connect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect([checks(), questions.length, sources.length]).toEqual(before);
      expect(sources.every(({ closed }) => closed)).toBe(true);
      expect(signedOut).toEqual([]);
    },
  );

  it("ends with the sign-in, and nothing opens it again", async () => {
    const { link, phone, sources, signedOut, opened } = fixture();
    link.begin();
    await opened();
    phone.standing = { kind: "signed-out", message: "期限が切れました。" };
    sources[0]?.onerror?.();
    await settle();
    expect(signedOut).toEqual(["期限が切れました。"]);
    link.shown();
    link.connect();
    link.doubt();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sources).toHaveLength(1);
  });

  it("keeps what it heard of each state, and says which it has as it opens another stream", async () => {
    const { link, sources, had, stands, opened } = fixture();
    const [snapshot, theme] = [
      PROJECTION_CALLS.onSnapshot.channel,
      PAGE_CALLS.onTheme.channel,
    ];
    const heard: unknown[] = [];
    link.onState(snapshot, (value) => heard.push(value));
    link.begin();
    expect(had).toEqual([[]]);
    stands(snapshot, "one", "v1");
    stands(theme, "dark", "v2");
    await opened();
    stands(snapshot, "two", "v3");
    sources[0]?.onerror?.();
    await settle();
    expect(had[1]).toEqual(["v3", "v2"]);
    // DevHub says neither again: what listens has it already.
    await opened();
    expect(heard).toEqual(["one", "two"]);
    const late: unknown[] = [];
    link.onState(theme, (value) => late.push(value));
    await settle();
    expect(late).toEqual(["dark"]);
    expect(() => link.onState("made-up", () => undefined)).toThrow(/no state/u);
  });
});
