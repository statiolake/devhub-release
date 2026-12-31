import { aTaskAgent } from "./taskAgents.testKit.js";
import { type AgentId, sessionId, type SessionId, type TaskId } from "./ids.js";
import type { Agent } from "./agent.js";
import { anAgentId, aTaskId } from "./ids.testKit.js";
import { agentAs, type AgentSaid } from "./agents.testKit.js";
import type { TaskAgent } from "./taskAgents.js";
import { describe, expect, it } from "vitest";
import type { Task } from "./tasks.js";
import {
  agentsByTask,
  agentsTaken,
  holderOf,
  presenceOf,
  openAgentOf,
} from "./taskPresence.js";
import { made } from "./tasks.testKit.js";

describe("presence: where a task's agent record stands now, off the roster alone", () => {
  const record = {
    agentId: anAgentId("a"),
    sessions: ["s1", "s2"].map(sessionId),
  };
  const gui = (id: AgentId, more: Partial<AgentSaid> = {}) =>
    agentAs({ ...more, id });
  it.each([
    ["no agent open", [], "closed"],
    [
      "the agent it names, managed, followed kind",
      [gui(anAgentId("a"))],
      "open a followed",
    ],
    [
      "the agent it names, not managed",
      [gui(anAgentId("a"), { managed: false })],
      "open a unfollowed",
    ],
    [
      "the agent it names, a kind not followed",
      [gui(anAgentId("a"), { kind: "cursor" })],
      "open a unfollowed",
    ],
    [
      "the agent it names, a terminal",
      [agentAs({ id: anAgentId("a"), presentation: "tui" })],
      "open a terminal",
    ],
    [
      "the orchestrator itself",
      [gui(anAgentId("a"))],
      "open a unfollowed",
      anAgentId("a"),
    ],
    [
      "another going on with its last session",
      [gui(anAgentId("b"), { sessionId: sessionId("s2") })],
      "open b followed",
    ],
    [
      "another on an earlier session of it",
      [gui(anAgentId("b"), { sessionId: sessionId("s1") })],
      "closed",
    ],
    [
      "one going on with its session while it is open: the one it names",
      [
        gui(anAgentId("a")),
        gui(anAgentId("b"), { sessionId: sessionId("s2") }),
      ],
      "open a followed",
    ],
    [
      "a terminal going on with its session",
      [
        agentAs({
          id: anAgentId("b"),
          presentation: "tui",
          sessionId: sessionId("s2"),
        }),
      ],
      "open b terminal",
    ],
  ] as const)("%s", (_, roster, expected, orchestratorId?: AgentId) => {
    const presence = presenceOf(record, roster, orchestratorId);
    expect(
      presence.kind === "closed"
        ? "closed"
        : `open ${presence.agent.id} ${presence.follow}`,
    ).toBe(expected);
  });

  it("is read off the roster only: the record's stop (`stoppedAt`) does not change it", () => {
    expect(
      presenceOf(
        { ...record, stoppedAt: 5 } as typeof record,
        [gui(anAgentId("a"))],
        undefined,
      ).kind,
    ).toBe("open");
  });
});

describe("the holder of a task (holderOf)", () => {
  const bound = (
    agents: { agentId: AgentId; kind?: string; sessionIds?: SessionId[] }[],
  ) =>
    ({
      ...made(),
      agents: agents.map((one) => ({
        agentId: anAgentId(one.agentId),
        name: one.agentId,
        boundAt: 100,
        sessions: one.sessionIds ?? [],
        ...(one.kind === undefined ? {} : { kind: one.kind }),
      })),
      ...(agents[0] === undefined
        ? {}
        : { memberId: anAgentId(agents[0].agentId) }),
    }) as Task;
  const gui = (id: AgentId, more: Partial<AgentSaid> = {}) =>
    agentAs({ ...more, id });
  const kindOf = (task: Task, roster: readonly Agent[], sessionsRead = true) =>
    holderOf(task, { agents: roster, sessionsRead, obstacles: new Map() }).kind;

  it("is its member when open and followed, and none while it stops", () => {
    const task = bound([{ agentId: anAgentId("a") }]);
    expect(kindOf(task, [gui(anAgentId("a"))])).toBe("live");
    expect(kindOf(task, [gui(anAgentId("a"), { close: "running" })])).toBe(
      "none",
    );
  });

  it("is unfollowed when its member is open and not followed", () => {
    expect(
      kindOf(bound([{ agentId: anAgentId("a") }]), [
        gui(anAgentId("a"), { managed: false }),
      ]),
    ).toBe("unfollowed");
  });

  it("is a terminal when any record of it takes one, before its member", () => {
    const task = bound([
      { agentId: anAgentId("a") },
      { agentId: anAgentId("t") },
    ]);
    expect(
      kindOf(task, [
        gui(anAgentId("a")),
        gui(anAgentId("t"), { presentation: "tui" }),
      ]),
    ).toBe("terminal");
  });

  it("closed: resumable with a session of a kind that resumes, else none — and unread until the sessions are read", () => {
    expect(
      kindOf(
        bound([
          {
            agentId: anAgentId("a"),
            kind: "claude",
            sessionIds: [sessionId("s")],
          },
        ]),
        [],
      ),
    ).toBe("resumable");
    expect(
      kindOf(bound([{ agentId: anAgentId("a"), kind: "claude" }]), []),
    ).toBe("none");
    expect(
      kindOf(
        bound([
          {
            agentId: anAgentId("a"),
            kind: "claude",
            sessionIds: [sessionId("s")],
          },
        ]),
        [],
        false,
      ),
    ).toBe("sessionsNotRead");
  });

  it("is none when what its member resumes is known to be refused", () => {
    const task = bound([
      { agentId: anAgentId("a"), kind: "claude", sessionIds: [sessionId("s")] },
    ]);
    const obstacles = new Map([
      [anAgentId("a"), { kind: "no_session" as const, agent: "a" }],
    ]);
    expect(
      holderOf(task, { agents: [], sessionsRead: true, obstacles }).kind,
    ).toBe("none");
  });

  it("takes the agent going on with its member's session, under that agent's id", () => {
    const holder = holderOf(
      bound([
        {
          agentId: anAgentId("a"),
          kind: "claude",
          sessionIds: [sessionId("s")],
        },
      ]),
      {
        agents: [gui(anAgentId("b"), { sessionId: sessionId("s") })],
        sessionsRead: true,
        obstacles: new Map(),
      },
    );
    expect(holder.kind === "live" ? holder.record.agentId : holder.kind).toBe(
      "b",
    );
  });
});

describe("the open agent of a task's record (openAgentOf)", () => {
  const record = (agentId: AgentId, ...sessions: string[]): TaskAgent =>
    aTaskAgent({
      agentId,
      name: agentId,
      kind: "claude",
      sessions: sessions.map(sessionId),
    });

  it("is the one it names, else one going on with its session, unless another record names that one", () => {
    const first = record(anAgentId("gone"), "s");
    const named = record(anAgentId("next"), "s");
    const roster = [
      agentAs({ id: anAgentId("next"), sessionId: sessionId("s") }),
    ];
    const alone = { agents: [first] };
    expect(openAgentOf(first, alone, roster, roster)?.id).toBe("next");
    // The agent is another task's now.
    expect(openAgentOf(first, alone, roster, [])).toBeUndefined();
    const both = { agents: [first, named] };
    expect(openAgentOf(first, both, roster, roster)).toBeUndefined();
    expect(openAgentOf(named, both, roster, [])?.id).toBe("next");
  });
});

describe("the agents a task takes", () => {
  const gui = (id: AgentId, sessionId?: SessionId) =>
    agentAs({ id, ...(sessionId === undefined ? {} : { sessionId }) });
  const task = (id: TaskId, ...agents: [string, ...string[]][]) => ({
    id,
    agents: agents.map(([agentId, ...sessions]) => ({
      agentId: anAgentId(agentId),
      sessions: sessions.map(sessionId),
    })),
  });
  const ids = (agents: readonly Agent[]) => agents.map((one) => one.id);

  it("is an agent it names or one going on with its session, a name in another task first, in the roster's order", () => {
    const first = task(aTaskId(1), ["gone", "s1"], ["a"]);
    const second = task(aTaskId(2), ["named"]);
    const third = task(aTaskId(3), ["left", "s3"]);
    const tasks = [first, second, third];
    const roster = [
      gui(anAgentId("goes-on"), sessionId("s1")),
      gui(anAgentId("a")),
      gui(anAgentId("named"), sessionId("s3")),
      gui(anAgentId("nobody's"), sessionId("s9")),
    ];
    expect(ids(agentsTaken(first, tasks, roster))).toEqual(["goes-on", "a"]);
    expect(ids(agentsTaken(second, tasks, roster))).toEqual(["named"]);
    expect(agentsTaken(third, tasks, roster)).toEqual([]);
    const all = agentsByTask(tasks, roster);
    for (const one of tasks)
      expect(agentsTaken(one, tasks, roster)).toEqual(all.get(one.id) ?? []);
  });
});
