import { requestId, entryId } from "./conversation.js";
import type { AgentStop } from "./agentReading.js";
import { anAgentId } from "./ids.testKit.js";
import type { PermissionAsk, QuestionAsk } from "./conversationReadings.js";
import { bothRead } from "./refusal.js";
import { agentAs, type AgentSaid } from "./agents.testKit.js";
import { describe, expect, it } from "vitest";
import {
  agentHoldsBackground,
  agentWatched,
  agentWorks,
  memberStateOf,
} from "./memberState.js";

type Said = Omit<AgentSaid, "id">;
const idle: Said = {};
const working: Said = { status: "working" };
/** What stands of an Agent beside `status`, whose words the rules do not read. */
const permission: PermissionAsk = {
  request: requestId("p"),
  what: "Bash",
  choices: [],
};
const question: QuestionAsk = { request: requestId("q"), questions: [] };
const stop: AgentStop = { kind: "failed", reason: bothRead("failed") };
const agent = (said: Said) => agentAs({ ...said, id: anAgentId("a") });
type World = Partial<Parameters<typeof memberStateOf>[1]> & {
  readonly agents?: readonly Said[];
};
/** The member of a task whose Agents say `agents`, at rest unless said. */
const stateOf = ({ agents = [idle], ...own }: World = {}) =>
  memberStateOf(agents.map(agent), {
    runs: false,
    headRead: false,
    off: false,
    stands: false,
    ...own,
  });
/** Why it works, else what it waits on. */
const readOf = (more: World) => {
  const { working, asks } = stateOf(more);
  return [
    ...[...working].sort(),
    ...(asks.prompt ? ["asks a prompt"] : []),
    ...(asks.question ? ["asks a question"] : []),
  ].join(", ");
};

/** Its last turn, stopped at a usage limit it stands at. */
const LIMITED = {
  outcome: "failed",
  stopped: {
    kind: "limit",
    entry: entryId("t1"),
    resetsAt: undefined,
    over: false,
  },
} as const;

describe("one agent at work (agentWorks)", () => {
  it.each([
    ["a turn running", working, true],
    ["words queued for it", { ...idle, sending: true }, true],
    ["at rest", idle, false],
    [
      "a turn running when last read, its machine not asked since",
      { ...working, notRead: true },
      true,
    ],
    ["stopping", { ...working, close: "running" }, false],
    ["an upkeep turn", { ...working, turnFor: "upkeep" }, false],
    [
      "on its CLI's prompt, words queued behind it (F21)",
      { ...working, sending: true, permission },
      false,
    ],
    ["asking its question", { ...working, question }, false],
    [
      "stopped by a failure, words queued for it that it cannot take",
      { status: "error", sending: true, stop },
      false,
    ],
    [
      "stopped at a usage limit, words queued for it",
      { ...idle, sending: true, lastTurn: LIMITED },
      false,
    ],
  ] as const)("%s: %s", (_, said, expected) => {
    expect(agentWorks(agent(said))).toBe(expected);
  });
});

describe("background work behind an ended turn (agentHoldsBackground)", () => {
  const background: Said = { status: "background" };
  it.each([
    ["its turn ended, something it started still listed", background, true],
    ["a turn running", working, false],
    ["at rest", idle, false],
    ["stopping", { ...background, close: "running" }, false],
    ["on its CLI's prompt", { ...background, permission }, false],
    ["stopped at a usage limit", { ...background, lastTurn: LIMITED }, false],
  ] as const)("%s: %s", (_, said, expected) => {
    const one = agent(said);
    expect(agentHoldsBackground(one)).toBe(expected);
    expect(agentWatched(one)).toBe(expected || agentWorks(one));
  });

  it("is not work: its member does not work", () => {
    expect(agentWorks(agent(background))).toBe(false);
    expect(readOf({ agents: [background] })).toBe("");
  });
});

describe("a task's member (memberStateOf)", () => {
  it.each([
    ["DevHub's run on it", { runs: true }, "run"],
    [
      "its task waits on someone (a usage limit, a failure): what is on its way is no work",
      {
        stands: true,
        runs: true,
        headRead: true,
        agents: [{ ...idle, sending: true }],
      },
      "",
    ],
    ["a turn's end being read", { headRead: true }, "head"],
    ["an agent's turn", { agents: [working] }, "turn"],
    [
      "words queued for an agent",
      { agents: [{ ...idle, sending: true }] },
      "queued",
    ],
    [
      "one agent asks, another works: the work, and what it asks",
      { agents: [{ ...idle, question }, working] },
      "turn, asks a question",
    ],
    [
      "its prompt with words queued behind it: the person's (F21)",
      { agents: [{ ...working, sending: true, permission }] },
      "asks a prompt",
    ],
    [
      "its prompt with DevHub's words on their way behind it: the person's",
      { agents: [{ ...working, permission }], runs: true },
      "asks a prompt",
    ],
    [
      "each reason it works, and that it asks",
      {
        runs: true,
        headRead: true,
        agents: [working, { ...idle, sending: true }, { ...idle, question }],
        off: true,
      },
      "head, queued, run, turn, asks a question",
    ],
    ["at rest", {}, ""],
    ["closed, nothing running", { agents: [] }, ""],
  ] as const)("%s", (_, more, expected) => {
    expect(readOf(more as World)).toBe(expected);
  });
});
