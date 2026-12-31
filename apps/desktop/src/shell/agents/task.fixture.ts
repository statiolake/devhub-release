import { anEscalationId, aTaskId, numberOf } from "../../model/ids.testKit";
import { aTaskWire } from "../../ipc/orchestratorBoard.testKit";
import type { TaskId } from "../../model/ids";
import type { EscalationWire, TaskWire } from "../../ipc/orchestratorBoard";
import type { TaskState, TaskStateKind } from "../../model/taskState";

/** What is left out is derived. */
export type TaskOverrides = Omit<Partial<TaskWire>, "plan" | "state"> & {
  readonly plan?: Partial<TaskWire["plan"]>;
  readonly state?: TaskState | TaskStateKind;
};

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
 * Runnable, with no links, agents or questions, unless `overrides` say
 * otherwise. Its state, unless given: 処理中 with an agent at work, 待機 when
 * what is before it is not satisfied, else 確認中.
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
    id: aTaskId(1),
    title: "ログイン画面の 500 エラーを直す",
    ...overrides,
    state: typeof state === "string" ? stateOf(state) : state,
    plan: { after: [], before: [], ...overrides.plan },
  });
}

/** Open, unless `overrides` answer or withdraw it. */
export function questionWire(
  overrides: Partial<EscalationWire> = {},
): EscalationWire {
  const id = overrides.id ?? anEscalationId(1);
  return {
    id,
    number: numberOf(id),
    taskId: aTaskId(1),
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

export function askingTask(
  id: TaskId,
  overrides: TaskOverrides = {},
): TaskWire {
  return taskWire({
    id,
    state: "answer",
    escalations: [
      questionWire({
        id: anEscalationId(numberOf(id)),
        taskId: id,
      }),
    ],
    ...overrides,
  });
}
