import { describe, expect, it } from "vitest";
import { EMPTY_TRANSCRIPT, type Transcript } from "./conversation.js";
import {
  agentHoldsBackground,
  agentWatched,
  agentWorks,
  memberStateOf,
  SILENT_TURN_MS,
  writtenSilentSince,
  type MemberAgent,
  type MemberFacts,
} from "./memberState.js";

const idle: MemberAgent = { status: "idle", stopping: false };
const working: MemberAgent = { status: "working", stopping: false };
const facts = (more: Partial<MemberFacts> = {}): MemberFacts => ({
  holder: "live",
  agents: [idle],
  runs: false,
  headRead: false,
  off: false,
  ...more,
});
const kindOf = (more: Partial<MemberFacts>) => {
  const state = memberStateOf(facts(more));
  return state.stuck === undefined ? state.kind : `stuck ${state.stuck}`;
};

describe("one agent at work (agentWorks)", () => {
  it.each([
    ["a turn running", working, true],
    ["words queued for it", { ...idle, sending: true }, true],
    ["at rest", idle, false],
    ["stopping", { ...working, stopping: true }, false],
    ["an upkeep turn", { ...working, maintenance: true }, false],
    [
      "on its CLI's prompt, words queued behind it (F21)",
      { ...working, sending: true, permission: {} },
      false,
    ],
    ["asking its question", { ...working, question: {} }, false],
    [
      "stopped by a failure, words queued for it that it cannot take",
      { status: "error", stopping: false, sending: true, stop: {} },
      false,
    ],
    [
      "stopped at a usage limit, words queued for it",
      { ...idle, sending: true, limitStop: {} },
      false,
    ],
  ] as const)("%s: %s", (_, agent, expected) => {
    expect(agentWorks(agent)).toBe(expected);
  });
});

describe("background work behind an ended turn (agentHoldsBackground, #261)", () => {
  const background = { status: "background", stopping: false };
  it.each([
    ["its turn ended, something it started still listed", background, true],
    ["a turn running", working, false],
    ["at rest", idle, false],
    ["stopping", { ...background, stopping: true }, false],
    ["on its CLI's prompt", { ...background, permission: {} }, false],
    ["stopped at a usage limit", { ...background, limitStop: {} }, false],
  ] as const)("%s: %s", (_, agent, expected) => {
    expect(agentHoldsBackground(agent)).toBe(expected);
    expect(agentWatched(agent)).toBe(expected || agentWorks(agent));
  });

  it("is not work, and is said on the member's state whatever its kind", () => {
    expect(agentWorks(background)).toBe(false);
    const state = memberStateOf(facts({ agents: [background] }));
    expect(state.kind).toBe("idle");
    expect(state.background).toBe(true);
    expect(memberStateOf(facts({ agents: [idle] })).background).toBe(false);
  });
});

describe("a task's member (memberStateOf): the first that holds", () => {
  it.each([
    [
      "a terminal holds it, before all",
      { holder: "terminal", runs: true },
      "stuck terminal",
    ],
    [
      "a turn silent for the threshold (10 minutes), before its work",
      { agents: [{ ...working, quietFor: SILENT_TURN_MS }], runs: true },
      "stuck silent",
    ],
    [
      "a turn silent for less: working",
      { agents: [{ ...working, quietFor: SILENT_TURN_MS - 1 }] },
      "working",
    ],
    [
      "silent but idle, or waiting on the person: not a silent turn",
      {
        agents: [
          { ...idle, quietFor: SILENT_TURN_MS * 3 },
          { ...working, permission: {}, quietFor: SILENT_TURN_MS * 3 },
        ],
      },
      "waiting",
    ],
    ["DevHub's run on it", { runs: true }, "working"],
    [
      "its task waits on someone (a usage limit, a failure): what is on its way is no work (#290)",
      {
        stands: true,
        runs: true,
        headRead: true,
        agents: [{ ...idle, sending: true }],
      },
      "idle",
    ],
    ["a turn's end being read", { headRead: true }, "working"],
    ["an agent's turn", { agents: [working] }, "working"],
    [
      "words queued for an agent",
      { agents: [{ ...idle, sending: true }] },
      "working",
    ],
    [
      "one agent asks, another works: the work first",
      { agents: [{ ...idle, question: {} }, working] },
      "working",
    ],
    [
      "its prompt with words queued behind it: the person's (F21)",
      { agents: [{ ...working, sending: true, permission: {} }] },
      "waiting",
    ],
    [
      "its question, not off",
      { agents: [{ ...idle, question: {} }] },
      "waiting",
    ],
    [
      "its question in off: queued (G)",
      { agents: [{ ...idle, question: {} }], off: true },
      "queued",
    ],
    [
      "its prompt in off: the person's still",
      { agents: [{ ...idle, permission: {}, question: {} }], off: true },
      "waiting",
    ],
    [
      "open and not followed, nothing else",
      { holder: "unfollowed" },
      "stuck unfollowed",
    ],
    [
      "not followed, at work all the same",
      { holder: "unfollowed", agents: [working] },
      "working",
    ],
    ["at rest", {}, "idle"],
    ["closed, nothing running", { holder: "resumable", agents: [] }, "idle"],
  ] as const)("%s", (_, more, expected) => {
    expect(kindOf(more as Partial<MemberFacts>)).toBe(expected);
  });

  it("says each reason it works, and whether it asks, whatever its kind", () => {
    const state = memberStateOf(
      facts({
        holder: "terminal",
        runs: true,
        headRead: true,
        agents: [
          working,
          { ...idle, sending: true },
          { ...idle, permission: {} },
        ],
      }),
    );
    expect([...state.working].sort()).toEqual([
      "head",
      "queued",
      "run",
      "turn",
    ]);
    expect(state.asks).toEqual({ prompt: true, question: false });
  });

  it("queues a question in off whatever else holds (the wire's questionQueued), and only in off", () => {
    const asking = { ...idle, question: {} };
    expect(
      memberStateOf(facts({ agents: [asking, working], off: true }))
        .questionQueued,
    ).toBe(true);
    expect(
      memberStateOf(facts({ agents: [asking], off: false })).questionQueued,
    ).toBe(false);
    expect(
      memberStateOf(facts({ agents: [{ ...idle, permission: {} }], off: true }))
        .questionQueued,
    ).toBe(false);
  });
});

describe("a silent turn (the owner's decision)", () => {
  it("is one that has said nothing for 10 minutes", () => {
    expect(SILENT_TURN_MS).toBe(10 * 60_000);
  });
});

describe("the clock of a written message (writtenSilentSince, the note's I3)", () => {
  const transcript = (
    more: Partial<{ sending: unknown[]; turnOpen: boolean }> = {},
  ) =>
    ({
      ...EMPTY_TRANSCRIPT,
      sending: more.sending ?? [{ id: "sent:1" }],
      turnOpen: more.turnOpen ?? false,
    }) as unknown as Transcript;

  it("starts at the write, and holds while nothing changes", () => {
    expect(writtenSilentSince(undefined, transcript(), false, 5)).toBe(5);
    expect(writtenSilentSince(5, transcript(), false, 700_000)).toBe(5);
  });

  it("starts again whenever the entries change", () => {
    expect(writtenSilentSince(5, transcript(), true, 900)).toBe(900);
  });

  it("does not run while a turn is open: a long tool call is a turn at work", () => {
    expect(
      writtenSilentSince(5, transcript({ turnOpen: true }), false, 700_000),
    ).toBeUndefined();
  });

  it("does not run with nothing written waiting: a working agent with old entries is not silent", () => {
    expect(
      writtenSilentSince(5, transcript({ sending: [] }), false, 700_000),
    ).toBeUndefined();
  });

  it("is not a silent member without it, however long it works", () => {
    expect(memberStateOf(facts({ agents: [{ ...working }] })).kind).toBe(
      "working",
    );
  });
});
