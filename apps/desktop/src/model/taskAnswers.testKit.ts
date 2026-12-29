/**
 * What is answered about a task, over many combinations of its facts
 * (`taskAnswers.test.ts`): the combinations, in words of their own that no
 * module of the app shares, and how each reads as the app's facts.
 *
 * `taskAnswers.pin.txt` is the table: under each answer (its state as an
 * Agent and the screen read it, what the pass acts on and bounds, whether
 * anything may be told, what the pass does, the loop's own condition) the
 * combinations that have it. A change of an answer is a change of that file.
 */

import { linkId } from "./github.js";
import { anAnswerDelivery } from "./tasks.testKit.js";
import { aFailedAct } from "./failedAct.testKit.js";
import { troubleId, taskId, escalationId } from "./orchestrationIds.js";
import type { FailedAct, TaskAct } from "./failedAct.js";
import { judge, loopCondition, loopStep, type LoopAction } from "./loop.js";
import type { Rung } from "./row.js";
import { taskSubject } from "./subject.js";
import { nextOf, type TaskMoment } from "./taskMoment.js";
import {
  anEscalation,
  aRow,
  aTask,
  aTrouble,
  taskMoment,
  LIMIT_WORDS,
  type OwnHold,
  SCREENED,
} from "./taskMoment.testKit.js";
import {
  dueOf,
  stateWhy,
  taskStateDisplayWords,
  taskStateOf,
  taskStateWords,
} from "./taskState.js";
import type { Trouble } from "./troubles.js";
import {
  causeCondition,
  causeOf,
  isStep,
  stepRule,
  waitWords,
  type Cause,
  type NextStep,
  type UnreadWait,
  type Wait,
  waitKey,
} from "./wait.js";
import { holdsEscalation } from "./waitReports.js";

/** One task's facts at one moment, as plainly as they can be said. */
export interface World {
  readonly holder:
    | "live"
    | "resumable"
    | "none"
    | "unfollowed"
    | "sessionsNotRead"
    | "terminal";
  readonly working: boolean;
  readonly background: boolean;
  readonly asks?: "prompt" | "question" | undefined;
  readonly direct: boolean;
  readonly leaderTurn?: "going" | "no profile" | undefined;
  readonly screener: boolean;
  readonly rereading: boolean;
  /** What of its own holds it, but for who holds it. */
  readonly held?:
    | "cleanup"
    | "usage"
    | "stopped"
    | "stopped with the network"
    | "gated"
    | "blocked"
    | "paused state"
    | "cards unread"
    | undefined;
  readonly mode: "full" | "off";
  readonly away: boolean;
  readonly words?: "leader's" | "person's" | undefined;
  readonly answerDue: boolean;
  readonly questionDue: boolean;
  readonly screeningDue: boolean;
  readonly event?: Rung | undefined;
  readonly muted: boolean;
  /** What stands before the person; `stall`: only that it stands still. */
  readonly before?: "escalation" | "trouble" | "stall" | undefined;
  /** The cause it stands still on, whose report the person has seen. */
  readonly known?: string | undefined;
  /** An escalation not before the person: a draft, or being judged. */
  readonly unshown?: "draft" | "screener's" | "leader's" | undefined;
  /** An open report about it on another task; `stall`: that it stands still. */
  readonly reported?: "stall" | "other" | undefined;
  readonly failed?: `${TaskAct} ${1 | 3}` | undefined;
  readonly readFailed?: 1 | 3 | undefined;
  readonly ending: boolean;
  readonly tracking: boolean;
  readonly leader: boolean;
  readonly sessionsRead: boolean;
  readonly factsRead: boolean;
  /** GitHub's rate limit holds the reads on demand; the re-read before telling. */
  readonly limited?: "cards" | "re-read" | undefined;
  /** What acts next was found due for its whole bound. */
  readonly stood: boolean;
}

/** Its member at rest, everything read, nothing due. */
const REST: World = {
  holder: "live",
  working: false,
  background: false,
  direct: false,
  screener: false,
  rereading: false,
  mode: "full",
  away: false,
  answerDue: false,
  questionDue: false,
  screeningDue: false,
  muted: false,
  ending: false,
  tracking: false,
  leader: true,
  sessionsRead: true,
  factsRead: true,
  stood: false,
};

/** Every other value of every fact. */
const OTHER: readonly Partial<World>[] = [
  ...(
    ["resumable", "none", "unfollowed", "sessionsNotRead", "terminal"] as const
  ).map((holder) => ({ holder })),
  { working: true },
  { background: true },
  { asks: "prompt" },
  { asks: "question" },
  { direct: true },
  { leaderTurn: "going" },
  { leaderTurn: "no profile" },
  { screener: true },
  { rereading: true },
  ...(
    [
      "cleanup",
      "usage",
      "stopped",
      "stopped with the network",
      "gated",
      "blocked",
      "paused state",
      "cards unread",
    ] as const
  ).map((held) => ({ held })),
  { mode: "off" },
  { away: true },
  { words: "leader's" },
  { words: "person's" },
  { answerDue: true },
  { questionDue: true },
  { screeningDue: true },
  { event: "member" },
  { event: "leader" },
  { event: "master" },
  { muted: true },
  { before: "escalation" },
  { before: "trouble" },
  { before: "stall" },
  { known: "no_leader" },
  { known: "card example/app#7" },
  { unshown: "draft" },
  { unshown: "screener's" },
  { unshown: "leader's" },
  { reported: "stall" },
  { reported: "other" },
  { failed: "read 1" },
  { failed: "read 3" },
  { failed: "leader_turn 1" },
  { failed: "leader_turn 3" },
  { failed: "words 1" },
  { failed: "send 3" },
  { failed: "cleanup 1" },
  { failed: "cleanup 3" },
  { readFailed: 1 },
  { readFailed: 3 },
  { ending: true },
  { tracking: true },
  { leader: false },
  { sessionsRead: false },
  { factsRead: false },
  { limited: "cards" },
  { limited: "re-read" },
  { stood: true },
];

const nameOf = (change: Partial<World>) =>
  Object.entries(change)
    .map(([fact, value]) =>
      value === true
        ? fact
        : value === false
          ? `no ${fact}`
          : `${fact}: ${String(value)}`,
    )
    .join(", ");

/** The rest, each other value alone, and each two of them together, by name. */
export function* worlds(): Generator<readonly [string, World]> {
  yield ["at rest", REST];
  for (const [at, one] of OTHER.entries()) {
    yield [nameOf(one), { ...REST, ...one }];
    for (const two of OTHER.slice(at + 1))
      if (!Object.keys(two).some((fact) => fact in one))
        yield [`${nameOf(one)} + ${nameOf(two)}`, { ...REST, ...one, ...two }];
  }
}

const NEXT_TRY = new Date(2026, 0, 5, 5, 18).getTime();

function failure(act: TaskAct, tries: number): FailedAct {
  return aFailedAct({
    act,
    reason: { message: "HTTP 502", shown: "502" },
    tries,
    next: NEXT_TRY,
  });
}

const failedOf = (world: World): FailedAct | undefined => {
  if (world.failed === undefined) return undefined;
  const [act, tries] = world.failed.split(" ") as [TaskAct, string];
  // The clean-up is the act of a task that ends, and its only one.
  return world.ending === (act === "cleanup")
    ? failure(act, Number(tries))
    : undefined;
};

function unreadOn(world: World): UnreadWait {
  if (world.away) return { kind: "network" };
  if (world.readFailed !== undefined)
    return { kind: "retry", failed: failure("read", world.readFailed) };
  return world.limited === "cards"
    ? { kind: "rate_limit", words: LIMIT_WORDS }
    : { kind: "github" };
}

function heldOf(world: World): OwnHold | undefined {
  switch (world.held) {
    case undefined:
      return undefined;
    case "cleanup":
      return { kind: "cleanup", what: "完了" };
    case "usage":
      return { kind: "usage", cli: "claude", resetsAt: NEXT_TRY };
    case "stopped":
      return { kind: "stopped", cli: "claude", why: "sign_in" };
    case "stopped with the network":
      return { kind: "stopped", cli: "claude", why: "failed", network: true };
    case "gated":
      return { kind: "gated" };
    case "blocked":
      return { kind: "cards", cards: { kind: "blocked" } };
    case "paused state":
      return { kind: "cards", cards: { kind: "held", state: "寝かせ中" } };
    case "cards unread":
      return { kind: "unread", on: unreadOn(world) };
  }
}

const causeNamed = (name: string): Cause =>
  name.startsWith("card ")
    ? { kind: "card", key: linkId(name.slice("card ".length)) }
    : { kind: "no_leader" };

function troublesOf(world: World): readonly Trouble[] {
  const still = {
    subject: taskSubject(taskId(1)),
    kind: "task_stalled",
    marks: { kind: "failed", act: "send" },
  } as const;
  const elsewhere = { id: troubleId(9), taskId: taskId(2) };
  return [
    ...(world.before === "trouble" ? [aTrouble()] : []),
    ...(world.before === "stall" ? [aTrouble(still)] : []),
    ...(world.known === undefined
      ? []
      : [
          aTrouble(causeCondition(causeNamed(world.known)), {
            id: troubleId(8),
            tasks: [taskId(1)],
            seen: { at: 0 },
          }),
        ]),
    ...(world.reported === "stall" ? [aTrouble(still, elsewhere)] : []),
    ...(world.reported === "other"
      ? [
          aTrouble(
            { ...still, kind: "unseen_words", marks: "failed" },
            elsewhere,
          ),
        ]
      : []),
  ];
}

/** `world` as the rules read a task. */
function momentOf(world: World): TaskMoment {
  const moment = taskMoment({
    task: aTask({
      ...(world.tracking ? { tracking: true as const } : {}),
      agents: [
        {
          ...aTask().agents[0]!,
          ...(world.direct ? { directTalk: 1 } : {}),
        },
      ],
    }),
    ending: world.ending,
    background: world.background,
    holder: world.holder,
    working: world.working,
    asks: world.asks,
    leaderTurn:
      world.leaderTurn === "no profile" ? "no_profile" : world.leaderTurn,
    screener: world.screener,
    reread:
      world.rereading || world.limited === "re-read"
        ? { reading: world.rereading, limited: world.limited === "re-read" }
        : undefined,
    held: heldOf(world),
    off: world.mode === "off",
    away: world.away,
    words:
      world.words !== undefined
        ? [
            {
              from: world.words === "person's" ? "person" : "leader",
              text: "続けて",
              at: 0,
            },
          ]
        : [],
    answers: world.answerDue
      ? [anAnswerDelivery({ escalation: escalationId(3), title: "質問" })]
      : [],
    event:
      world.event === undefined ? undefined : aRow("no_progress", world.event),
    muted: world.muted ? aRow("ci_failing") : undefined,
    requests: [
      ...(world.questionDue ? [aRow("question")] : []),
      ...(world.screeningDue ? [aRow("screening")] : []),
    ],
    escalations: [
      ...(world.before === "escalation" ? [anEscalation()] : []),
      ...(world.unshown === "draft"
        ? [anEscalation({ id: escalationId(2), draft: {} })]
        : []),
      ...(world.unshown === "screener's" || world.unshown === "leader's"
        ? [
            anEscalation({
              id: escalationId(2),
              screening: {},
              ...(world.unshown === "leader's" ? { screener: SCREENED } : {}),
            }),
          ]
        : []),
    ],
    troubles: troublesOf(world),
    leader: world.leader,
    sessionsRead: world.sessionsRead,
    factsRead: world.factsRead,
    limited: world.limited === "cards",
    failed: failedOf(world),
  });
  if (!world.stood) return moment;
  const { on } = nextOf({ ...moment, troubles: [] });
  return isStep(on)
    ? { ...moment, stood: { on: waitKey(on), ms: stepRule(on).limitMs } }
    : moment;
}

function stepWords(on: NextStep): string {
  const key =
    on.kind === "tell"
      ? `tell ${on.event} ${on.rung}`
      : on.kind === "no_leader"
        ? `wait ${on.screening === true ? "screening_leader" : "leader"}`
        : `wait ${on.kind}`;
  return `${key} (${waitWords(on)})`;
}

function dueWords(moment: TaskMoment): string {
  const due = dueOf(moment);
  if (due === undefined) return "-";
  const on: Wait = due.on;
  if (due.overdue)
    return `REPORT ${waitKey(causeOf(on, moment.now.leader !== undefined) ?? on)}${holdsEscalation(on) ? ", its escalation first" : ""}`;
  if (isStep(on)) return stepWords(on);
  switch (on.kind) {
    case "retry":
      return `retry ${on.failed.act}`;
    case "reported":
      return "reported elsewhere";
    default:
      return on.kind;
  }
}

const actionWords = (one: LoopAction) =>
  one.kind === "tell"
    ? `tell ${one.rung} by ${one.via}${one.hold === undefined ? "" : ", held"}`
    : one.kind === "instruct"
      ? `instruct by ${one.via}`
      : one.kind;

/** Everything answered of `world`, in one line. */
export function answerOf(world: World): string {
  const moment = momentOf(world);
  const state = taskStateOf(moment);
  const why = stateWhy({ state });
  return [
    `${taskStateWords(state)} / ${taskStateDisplayWords(state)}${why === undefined ? "" : ` / ${why}`}`,
    `due: ${dueWords(moment)}`,
    judge(moment),
    `does: ${loopStep(moment).map(actionWords).join(", ") || "-"}`,
    `reads: ${loopCondition(moment) ?? "-"}`,
  ].join(" | ");
}

/** The table: each answer, and the combinations that have it, in their order. */
export function answersTable(): string {
  const by = new Map<string, string[]>();
  for (const [name, world] of worlds()) {
    const answer = answerOf(world);
    by.set(answer, [...(by.get(answer) ?? []), name]);
  }
  return [...by]
    .map(([answer, names]) => [`# ${answer}`, ...names].join("\n"))
    .join("\n\n")
    .concat("\n");
}

/** The answer of each combination, as `table` has it. */
export function readTable(table: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let answer = "";
  for (const line of table.split("\n"))
    if (line.startsWith("# ")) answer = line.slice(2);
    else if (line !== "") out.set(line, answer);
  return out;
}
