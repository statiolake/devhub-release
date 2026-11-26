import type { EscalationWire, TaskWire } from "../../ipc/contract";

/** A task's overrides, its plan in part: what is left out is derived. */
export type TaskOverrides = Omit<Partial<TaskWire>, "plan"> & {
  readonly plan?: Partial<TaskWire["plan"]>;
};

/**
 * A task as the board carries it, for tests: runnable, no links, no
 * agents, no questions, unless `overrides` say otherwise. Its state
 * (`plan.place`), unless given, is what its status and agents make it:
 * 回答待ち, 待機, 処理中 with an agent at work, else 確認待ち 1 (its line queued).
 */
export function taskWire(overrides: TaskOverrides = {}): TaskWire {
  const status = overrides.status ?? "in_progress";
  const atWork = (overrides.agents ?? []).some(
    (one) =>
      one.live && (one.status === "working" || one.status === "background"),
  );
  const place: TaskWire["plan"]["place"] =
    status === "done"
      ? { kind: "done" }
      : atWork
        ? { kind: "processing" }
        : status === "answer"
          ? { kind: "answer" }
          : status === "waiting" || overrides.plan?.state === "waiting"
            ? { kind: "waiting" }
            : { kind: "pending", order: 1 };
  return {
    id: 1,
    title: "ログイン画面の 500 エラーを直す",
    rev: 1,
    links: [],
    agents: [],
    createdAt: 0,
    updatedAt: 0,
    escalations: [],
    ...overrides,
    status,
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
    status: "answer",
    escalations: [questionWire({ id, taskId: id })],
    ...overrides,
  });
}
