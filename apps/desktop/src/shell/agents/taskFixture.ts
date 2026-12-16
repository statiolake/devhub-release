import type { EscalationWire, TaskWire } from "../../ipc/contract";

/** A task's overrides, its plan in part: what is left out is derived. */
export type TaskOverrides = Omit<Partial<TaskWire>, "plan"> & {
  readonly plan?: Partial<TaskWire["plan"]>;
};

/**
 * A task as the board carries it, for tests: runnable, no links, no
 * agents, no questions, unless `overrides` say otherwise. Its state, unless
 * given: 処理中 with an agent at work, 待機 when its plan waits, else 確認中
 * (a leader turn about it). `plan.place` follows the state.
 */
export function taskWire(overrides: TaskOverrides = {}): TaskWire {
  const atWork = (overrides.agents ?? []).some(
    (one) => one.live && one.status === "working",
  );
  const state =
    overrides.state ??
    (atWork
      ? "processing"
      : overrides.plan?.state === "waiting"
        ? "waiting"
        : "checking");
  const place: TaskWire["plan"]["place"] =
    state === "waiting"
      ? { kind: "waiting", why: { kind: "gated" } }
      : state === "unread"
        ? { kind: "unread", why: { kind: "reading" } }
        : { kind: state };
  return {
    id: 1,
    title: "ログイン画面の 500 エラーを直す",
    rev: 1,
    agents: [],
    createdAt: 0,
    updatedAt: 0,
    escalations: [],
    ...overrides,
    state,
    plan: {
      state: "runnable",
      place,
      after: [],
      before: [],
      ...overrides.plan,
    },
  };
}

/** A question on task `taskId`, open unless `overrides` answer or withdraw it. */
export function questionWire(
  overrides: Partial<EscalationWire> = {},
): EscalationWire {
  return {
    id: 1,
    taskId: 1,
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
  id: number,
  overrides: TaskOverrides = {},
): TaskWire {
  return taskWire({
    id,
    state: "answer",
    escalations: [questionWire({ id, taskId: id })],
    ...overrides,
  });
}
