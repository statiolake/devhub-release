import { sessionId } from "./ids.js";
import { describe, expect, it } from "vitest";
import {
  loopActions,
  loopArgsOf,
  loopFacts,
  loopHeldBy,
  loopMessage,
  loopRefused,
  loopRequestOf,
  loopWhy,
  newLoop,
  nextSlot,
  type AgentLoop,
  type LoopLimit,
  type LoopRequest,
  type LoopSetter,
} from "./agentLoop.js";
import { clockTime } from "./clockTime.js";
import { EMPTY_TRANSCRIPT } from "./conversation.js";

const MINUTE = 60_000;
const NOW = Date.parse("2026-01-05T09:00:00");
const CAPS = { maxRuns: 100, maxDays: 7 };
const PERSON: LoopSetter = { kind: "person" };
const SELF: LoopSetter = { kind: "self" };

type SetRequest = Extract<LoopRequest, { action: "set" }>;

const set = (over: Partial<SetRequest> = {}): SetRequest => ({
  action: "set",
  instruction: "look at the build",
  every: 10 * MINUTE,
  times: undefined,
  ...over,
});

const loop = (over: Partial<AgentLoop> = {}): AgentLoop => ({
  ...newLoop(set(), PERSON, sessionId("s1"), CAPS, NOW),
  ...over,
});

describe("a /loop line", () => {
  it("is one only as the first word", () => {
    expect(loopArgsOf("/loop 5m x")).toBe("5m x");
    expect(loopArgsOf("/loop")).toBe("");
    expect(loopArgsOf("/looper x")).toBeUndefined();
    expect(loopArgsOf("say /loop")).toBeUndefined();
  });

  it("reads the interval and the count, in either order, before the instruction", () => {
    const read = { request: set({ every: 5 * MINUTE, times: 3 }) };
    expect(loopRequestOf("5m --times 3 look at the build")).toEqual(read);
    expect(loopRequestOf("--times=3 5m look at the build")).toEqual(read);
    expect(loopRequestOf("1d look at the build")).toEqual({
      request: set({ every: 24 * 60 * MINUTE }),
    });
    for (const every of ["1h30m", "1.5h"])
      expect(loopRequestOf(`${every} look at the build`)).toEqual({
        request: set({ every: 90 * MINUTE }),
      });
  });

  it("without an interval leaves it to the Agent", () => {
    expect(loopRequestOf("look at the build")).toEqual({
      request: set({ every: undefined }),
    });
  });

  it("keeps an instruction of several lines, a command and later numbers as they are", () => {
    expect(loopRequestOf("10m /review 5m\nand --times 2")).toEqual({
      request: set({ instruction: "/review 5m\nand --times 2" }),
    });
  });

  it("takes pause, resume and stop alone", () => {
    expect(loopRequestOf("Stop")).toEqual({ request: { action: "stop" } });
    expect(loopRequestOf("stop the server when idle")).toEqual({
      request: set({
        instruction: "stop the server when idle",
        every: undefined,
      }),
    });
  });

  it.each(["", "5m", "5x look", "--times 0 look", "--times"])(
    "says what is missing in %j",
    (args) => {
      expect(loopRequestOf(args).refused).toBeTypeOf("string");
    },
  );
});

describe("what is refused", () => {
  it("is an interval under a minute, a count or an interval over the caps, and an empty instruction", () => {
    const why = (over: Partial<SetRequest>) =>
      loopRefused(set(over), undefined, PERSON, CAPS);
    expect(why({})).toBeUndefined();
    expect(why({ every: 20_000 })).toContain("30 秒");
    // One of the whole of its days comes when they are over: it is never sent.
    for (const days of [7, 8])
      expect(why({ every: days * 24 * 60 * MINUTE })).toContain(
        "「繰り返しの日数の上限」",
      );
    expect(why({ times: 101 })).toContain("「繰り返しの回数の上限」");
    expect(why({ instruction: " " })).toContain("空");
  });

  it("is an Agent putting its own in the place of somebody else's, which it may stop", () => {
    expect(loopRefused(set(), loop(), SELF, CAPS)).toContain(
      "devhub --tell agent loop stop",
    );
    expect(loopRefused({ action: "stop" }, loop(), SELF, CAPS)).toBeUndefined();
    expect(loopRefused(set(), loop({ by: SELF }), SELF, CAPS)).toBeUndefined();
    expect(loopRefused(set(), loop({ ended: "runs" }), SELF, CAPS)).toBe(
      undefined,
    );
    expect(loopRefused(set(), loop(), PERSON, CAPS)).toBeUndefined();
  });

  it("is anything asked of no loop, or `next` of a fixed one or out of its bounds", () => {
    const none = (by: LoopSetter) =>
      loopRefused({ action: "pause" }, undefined, by, CAPS);
    // Each is told the way that is its own.
    expect(none(PERSON)).toMatch(
      /動いている繰り返しはありません.*入力欄で \/loop/u,
    );
    expect(none(PERSON)).not.toContain("devhub");
    expect(none(SELF)).toMatch(
      /動いている繰り返しはありません.*devhub --tell agent loop/u,
    );
    const next = (every: number, of: AgentLoop) =>
      loopRefused({ action: "next", every }, of, SELF, CAPS);
    expect(next(20 * MINUTE, loop())).toContain("10 分");
    expect(next(20 * MINUTE, loop({ paced: "agent" }))).toBeUndefined();
    expect(next(61 * MINUTE, loop({ paced: "agent" }))).toContain("1h");
    expect(next(1000, loop({ paced: "agent" }))).toContain("30s");
  });
});

describe("a loop as it is set", () => {
  it("comes at once, but for a reminder and an Agent's own", () => {
    const first = (over: Partial<SetRequest>, by: LoopSetter) =>
      newLoop(set(over), by, sessionId("s1"), CAPS, NOW).next - NOW;
    expect(first({}, PERSON)).toBe(0);
    expect(first({ times: 1, every: 45 * MINUTE }, PERSON)).toBe(45 * MINUTE);
    expect(first({}, SELF)).toBe(10 * MINUTE);
  });

  it("goes on at the next of its times, however many it missed", () => {
    expect(nextSlot(NOW, 10 * MINUTE, NOW + 35 * MINUTE)).toBe(
      NOW + 40 * MINUTE,
    );
    expect(nextSlot(NOW, 10 * MINUTE, NOW)).toBe(NOW + 10 * MINUTE);
    expect(nextSlot(NOW + 1, 10 * MINUTE, NOW)).toBe(NOW + 1);
  });
});

describe("what the Agent is sent", () => {
  it("is the instruction, and how to end or pace it", () => {
    const fixed = loopMessage(loop({ runs: 2 }));
    expect(fixed).toContain("look at the build\n\n(DevHub の繰り返し、2 回目");
    expect(fixed).toContain("devhub --tell agent loop stop");
    expect(fixed).not.toContain("loop next");
    expect(loopMessage(loop({ runs: 1, paced: "agent" }))).toContain(
      "devhub --tell agent loop next",
    );
  });

  it("offers nothing more on the last run", () => {
    expect(loopMessage(loop({ runs: 3, maxRuns: 3 }))).not.toContain("--tell");
    expect(loopMessage(loop({ runs: 1, maxRuns: 1 }))).toContain("1 回だけ");
  });

  it("is a command alone, at a given interval", () => {
    expect(loopMessage(loop({ runs: 1, instruction: "/review" }))).toBe(
      "/review",
    );
  });
});

const shown = {
  ...loop({ next: NOW + 10 * MINUTE }),
  due: false,
  limit: undefined,
};

describe("a loop as it is drawn", () => {
  it("says when it comes first", () => {
    expect(loopFacts(shown, NOW)).toMatch(/^次回 .* · 10 分ごと · 0\/100 回/u);
    expect(loopFacts({ ...shown, due: true }, NOW)).not.toContain("次回");
    expect(loopFacts({ ...shown, paused: "asked" }, NOW)).not.toContain("次回");
  });

  it("says why it stands", () => {
    expect(loopWhy(shown, undefined, NOW)).toBeUndefined();
    expect(loopWhy({ ...shown, due: true }, "turn", NOW)).toContain(
      "番が終わったら",
    );
    expect(loopWhy({ ...shown, paused: "program" }, undefined, NOW)).toContain(
      "プログラム",
    );
    expect(loopWhy({ ...shown, failure: "x" }, undefined, NOW)).toContain("x");
  });

  it("says from when it goes on at a usage limit, and what it waits for where nothing says", () => {
    const at = NOW + 30 * MINUTE;
    const why = (limit: LoopLimit) =>
      loopWhy(
        { ...shown, due: true, limit },
        loopHeldBy(EMPTY_TRANSCRIPT, limit),
        NOW,
      );
    const from = `${clockTime(at, NOW)} 以降`;
    expect(why({ for: "reset", at })).toContain(from);
    expect(why({ for: "resume", at })).toContain(from);
    expect(why({ for: "orchestrator" })).toContain("Orchestrator");
    expect(why({ for: "word" })).toContain("分からない");
  });

  it("offers pausing or resuming, and always stopping", () => {
    expect(loopActions(loop())).toEqual(["pause", "stop"]);
    expect(loopActions(loop({ paused: "asked" }))).toEqual(["resume", "stop"]);
    expect(loopActions(loop({ ended: "days" }))).toEqual(["stop"]);
  });
});

it("waits for nothing in an empty conversation", () => {
  expect(loopHeldBy(EMPTY_TRANSCRIPT, undefined)).toBeUndefined();
});

it("waits for a turn, and for no goal that goes on from it", () => {
  const goal = {
    objective: "ship it",
    status: "checking",
    tokensUsed: undefined,
    tokenBudget: undefined,
    timeUsedSeconds: undefined,
    checks: 0,
    lastReason: undefined,
  } as const;
  expect(loopHeldBy({ ...EMPTY_TRANSCRIPT, goal }, undefined)).toBeUndefined();
  const turn = {
    ...EMPTY_TRANSCRIPT,
    state: { phase: "ready" as const, turn: "running" as const },
    goal: { ...goal, status: "active" as const },
  };
  expect(loopHeldBy(turn, undefined)).toBe("turn");
  expect(loopWhy({ ...shown, due: true }, "turn", NOW)).toContain("今の番");
});
