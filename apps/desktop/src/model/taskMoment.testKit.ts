/** A task as it stands at one moment (`TaskMoment`), for the tests of the rules that decide on it. */

import { SOME_MARKS } from "./condition.testKit.js";
import { entryId, requestId } from "./conversation.js";
import { aSuppressedEvent } from "./escalationKinds.testKit.js";
import { aCleanupHold } from "./tasks.testKit.js";
import { aGate } from "./plan.testKit.js";
import { anEscalationRecord } from "./escalations.testKit.js";
import { gateId, escalationId, taskId, troubleId } from "./orchestrationIds.js";
import type { Hold } from "./wait.js";
import { type Condition, type RowKind, taskCondition } from "./condition.js";
import { sessionId } from "./ids.js";
import type { Agent } from "./agent.js";
import { anAgentId } from "./ids.testKit.js";
import { agentAs } from "./agents.testKit.js";
import type { Escalation } from "./escalations.js";
import { ROW_RULES, withRung, type Rung, type Row } from "./row.js";
import type { Moment, TaskMoment } from "./taskMoment.js";
import type { EventSuppression } from "./escalationKinds.js";
import type { FailedAct } from "./failedAct.js";
import { gateRef, Plan, taskRef } from "./plan.js";
import type { TaskHolder } from "./taskPresence.js";
import type { Task } from "./tasks.js";
import type { Trouble } from "./troubles.js";

const RECORD = {
  agentId: anAgentId("a1"),
  name: "worker",
  kind: "claude" as const,
  sessions: [sessionId("s1")],
  boundAt: 0,
};

/** Task 1, held by agent `a1`, with `over`. */
export function aTask(over: Partial<Task> = {}): Task {
  return {
    id: taskId(1),
    title: "ログイン画面の 500 エラーを直す",
    rev: 1,
    premiseRev: 1,
    pulls: [],
    agents: [RECORD],
    member: anAgentId("a1"),
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

/** Task 1's row of `kind`, due on `rung` next. */
export function aRow(kind: RowKind, rung?: Rung): Row {
  const row: Row = {
    ...taskCondition(kind, taskId(1), SOME_MARKS[kind]),
    text: "事実",
    at: 0,
  };
  const { first } = ROW_RULES[kind];
  if (rung === undefined || rung === first) return row;
  const toMember = first === "member" ? withRung(row, "member", 0, "") : row;
  return rung === "master" ? withRung(toMember, "leader", 0, "") : toMember;
}

/** An escalation of task 1 on the board, with `over`. */
export function anEscalation(over: Partial<Escalation> = {}): Escalation {
  return anEscalationRecord({
    id: escalationId(1),
    taskId: taskId(1),
    title: "質問",
    question: { markdown: "どちら?", at: 0 },
    origin: "member",
    kind: "question",
    ...over,
  });
}

/** What the screener said of one the leader is to answer. */
export const SCREENED: NonNullable<Escalation["screener"]> = {
  at: 0,
  verdict: "failed",
  reason: { message: "", shown: "" },
};

/** An open report on task 1, with `over`. */
export function aTrouble(
  condition?: Condition,
  over: Partial<Trouble> = {},
): Trouble {
  return {
    id: troubleId(7),
    taskId: taskId(1),
    blocking: true,
    origin: "devhub",
    title: "報告",
    markdown: "",
    at: 0,
    ...(condition === undefined ? {} : { condition }),
    ...over,
  };
}

/** What holds it of its own, as the rules read it. */
export type OwnHold = Extract<
  Hold,
  {
    readonly kind:
      | "cleanup"
      | "usage"
      | "stopped"
      | "gated"
      | "cards"
      | "unread";
  }
>;

/** A task's facts as plainly as a test says them; `taskMoment` makes the app's objects of them. */
export interface Said
  extends Partial<Omit<TaskMoment, "now" | "taken" | "rows">> {
  /** Who holds it (`holderOf`). */
  readonly holder?: TaskHolder["kind"];
  /** An agent of it is at a turn; one waits on the person, for a permission or an answer. */
  readonly working?: boolean;
  readonly asks?: "prompt" | "question" | undefined;
  /** What of its own holds it. */
  readonly held?: OwnHold | undefined;
  /** Its clean-up runs. */
  readonly ending?: boolean;
  /** A leader is running. */
  readonly leader?: boolean;
  readonly off?: boolean;
  readonly away?: boolean;
  readonly sessionsRead?: boolean;
  /** An event of it that can go on, and one that stands muted. */
  readonly event?: Row | undefined;
  readonly muted?: Row | undefined;
  /** Its member's question, its screening: what is the leader's in a turn of its own. */
  readonly requests?: readonly Row[];
  readonly failed?: FailedAct | undefined;
  /** Its member's ended turn left background work the watch has not done with. */
  readonly background?: boolean;
  /** Its cards are read again before it is told on. */
  readonly rereading?: boolean;
  /** GitHub's rate limit holds the reads. */
  readonly limited?: boolean;
}

/** GitHub's rate limit, as a read it holds says it. */
export const LIMIT_WORDS = "GitHub の rate limit: 残り 3/5000";

/** Nobody but who the task needs, everything read, the mode on, and the network there. */
export const NOW: Moment = {
  at: 0,
  agents: [],
  live: new Map(),
  taken: new Map(),
  sessionsRead: true,
  plan: new Plan({ tasks: [], gates: [], edges: [] }),
  leader: anAgentId("leader"),
  leaderStarting: false,
  off: false,
  away: false,
  cardsReady: true,
  still: new Set(),
  obstacles: new Map(),
  networkStops: new Set(),
};

/** The plan with task 1 behind a gate not met yet. */
const GATED = new Plan({
  tasks: [aTask()],
  gates: [
    aGate({ id: gateId(1), by: { kind: "agent", agentId: anAgentId("a1") } }),
  ],
  edges: [{ from: gateRef(gateId(1)), to: taskRef(taskId(1)) }],
});

/** The facts `hold` is read off. */
function holding(hold: OwnHold | undefined): {
  readonly task?: Partial<Task>;
  readonly rows?: readonly Row[];
  readonly stopped?: Agent;
  readonly now?: Partial<Moment>;
  readonly facts?: Partial<TaskMoment>;
} {
  switch (hold?.kind) {
    case undefined:
      return {};
    case "cleanup":
      return {
        task: {
          cleanupHold: aCleanupHold({
            what: hold.what,
            leftovers: [{ root: "/w/x", reason: "残り" }],
          }),
        },
      };
    case "usage":
      return {
        rows: [
          {
            ...taskCondition("usage_limit", taskId(1), {
              agentId: anAgentId("a1"),
              cli: hold.cli,
              entry: entryId("e1"),
            }),
            text: "事実",
            at: 0,
            ...(hold.resetsAt === undefined ? {} : { until: hold.resetsAt }),
          },
        ],
      };
    case "stopped":
      return {
        stopped: agentAs({
          id: anAgentId("stopped"),
          stop: { kind: hold.why, reason: { message: "", shown: "" } },
        }),
        now:
          hold.network === true
            ? { networkStops: new Set([anAgentId("stopped")]) }
            : {},
      };
    case "gated":
      return { now: { plan: GATED } };
    case "cards":
      return { facts: { cards: hold.cards } };
    case "unread":
      return {
        facts: {
          cards: { kind: "unknown" },
          unreadFailure: "failed" in hold.on ? hold.on.failed : undefined,
        },
        now: {
          ...(hold.on.kind === "network" ? { away: true } : {}),
          ...(hold.on.kind === "rate_limit"
            ? { readsHeld: hold.on.words }
            : {}),
        },
      };
  }
}

/** Task 1 as it stands: its member at rest, everything read, nothing due — but for `said`. */
export function taskMoment(said: Said = {}): TaskMoment {
  const {
    holder = "live",
    working = false,
    asks,
    held,
    ending = false,
    leader = true,
    off = false,
    away = false,
    sessionsRead = true,
    event,
    muted,
    requests = [],
    failed,
    background = false,
    rereading = false,
    limited = false,
    task = aTask(),
    ...over
  } = said;
  const holds = holding(held);
  // The one that holds it, and one of its agents for each other thing said.
  const open =
    holder === "live" || holder === "unfollowed" || holder === "terminal";
  const others = [
    ...(asks === undefined
      ? []
      : [
          agentAs({
            id: anAgentId("asks"),
            ...(asks === "prompt"
              ? {
                  permission: {
                    request: requestId("r1"),
                    what: "Bash: pwd",
                    choices: [],
                  },
                }
              : { question: { request: requestId("r1"), questions: [] } }),
          }),
        ]),
    ...(working
      ? [agentAs({ id: anAgentId("works"), status: "working" })]
      : []),
    ...(background
      ? [agentAs({ id: anAgentId("background"), status: "background" })]
      : []),
    ...(holds.stopped === undefined ? [] : [holds.stopped]),
  ];
  const agents = [
    ...(open
      ? [
          agentAs({
            id: anAgentId("a1"),
            presentation: holder === "terminal" ? "tui" : "gui",
            managed: holder !== "unfollowed",
          }),
        ]
      : []),
    ...others,
  ];
  const [record, ...records] = task.agents;
  const rows = [event, muted, ...requests, ...(holds.rows ?? [])].filter(
    (one) => one !== undefined,
  );
  return {
    task: {
      ...task,
      ...holds.task,
      agents: [
        ...(record === undefined
          ? []
          : [holder === "none" ? { ...record, sessions: [] } : record]),
        ...records,
        ...others.map(({ id }) => ({ ...RECORD, agentId: id, sessions: [] })),
      ],
      ...(failed === undefined ? {} : { failedActs: [failed] }),
      ...(muted === undefined
        ? {}
        : {
            suppressed: [
              aSuppressedEvent({
                event: muted.kind as EventSuppression["event"],
                by: { kind: "escalation", id: escalationId(1) },
              }),
            ],
          }),
    },
    now: {
      ...NOW,
      agents,
      live: new Map(agents.map((one) => [one.id, one])),
      taken: new Map([[taskId(1), agents]]),
      leader: leader ? NOW.leader : undefined,
      off,
      away,
      sessionsRead: sessionsRead && holder !== "sessionsNotRead",
      ...(limited ? { readsHeld: LIMIT_WORDS } : {}),
      ...holds.now,
    },
    taken: agents,
    rows,
    carried: new Set(),
    words: [],
    answers: [],
    escalations: [],
    troubles: [],
    cleaning: ending,
    runs: new Set(),
    running: false,
    head: { read: true, reading: false },
    cards: { kind: "workable" },
    screener: false,
    reread: rereading || limited ? { reading: rereading, limited } : undefined,
    factsRead: true,
    ...holds.facts,
    ...over,
  };
}
