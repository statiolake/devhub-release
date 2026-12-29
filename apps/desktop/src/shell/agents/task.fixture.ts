import { aTaskWire } from "../../ipc/orchestratorBoard.testKit";
import {
  taskId,
  escalationId,
  type TaskId,
} from "../../model/orchestrationIds";
import type { EscalationWire, TaskWire } from "../../ipc/orchestratorBoard";
import type { TaskState, TaskStateKind } from "../../model/taskState";

/**
 * A task's overrides: its plan in part, and its state in full or by its kind
 * alone. What is left out is derived.
 */
export type TaskOverrides = Omit<Partial<TaskWire>, "plan" | "state"> & {
  readonly plan?: Partial<TaskWire["plan"]>;
  readonly state?: TaskState | TaskStateKind;
};

/** A state by its kind alone: 待機 on what is before it, 未読 on a read under way, 放置 until the next pass. */
export function stateOf(kind: TaskStateKind): TaskState {
  switch (kind) {
    case "waiting":
      return { kind, on: { kind: "gated" } };
    case "unread":
      return { kind, on: { kind: "github" } };
    case "neglected":
      return { kind, on: { kind: "pass" }, overdue: false };
    default:
      return { kind };
  }
}

/**
 * A task as the board carries it, for tests: runnable, no links, no
 * agents, no questions, unless `overrides` say otherwise. Its state, unless
 * given: 処理中 with an agent at work, 待機 when what is before it is not
 * satisfied, else 確認中 (a leader turn about it).
 */
export function taskWire(overrides: TaskOverrides = {}): TaskWire {
  const atWork = (overrides.agents ?? []).some(
    (one) => one.live && one.status === "working",
  );
  const state =
    overrides.state ??
    (atWork
      ? "processing"
      : (overrides.plan?.after ?? []).some((one) => !one.satisfied)
        ? "waiting"
        : "checking");
  return aTaskWire({
    id: taskId(1),
    title: "ログイン画面の 500 エラーを直す",
    ...overrides,
    state: typeof state === "string" ? stateOf(state) : state,
    plan: { after: [], before: [], ...overrides.plan },
  });
}

/** A question on task `taskId`, open unless `overrides` answer or withdraw it. */
export function questionWire(
  overrides: Partial<EscalationWire> = {},
): EscalationWire {
  return {
    id: escalationId(1),
    taskId: taskId(1),
    title: "どちらの方法で直すか",
    state: "open",
    origin: "member",
    kind: "question",
    recommendation: { text: "案 A で直す", option: "案 A", reversible: true },
    question: {
      markdown:
        "## 決めてほしいこと\nどちらで直すか\n\n## マスターに聞く理由\n挙動が変わる",
      at: 0,
      options: ["案 A", "案 B"],
    },
    links: [],
    createdAt: 0,
    ...overrides,
  };
}

/** A task 回答待ち on one open question. */
export function askingTask(
  id: TaskId,
  overrides: TaskOverrides = {},
): TaskWire {
  return taskWire({
    id,
    state: "answer",
    escalations: [questionWire({ id: escalationId(id), taskId: id })],
    ...overrides,
  });
}
