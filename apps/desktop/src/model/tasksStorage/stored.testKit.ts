import { planOf } from "../tasksPlan.js";
import {
  aGateId,
  anEscalationId,
  aTaskId,
  aTroubleId,
} from "../ids.testKit.js";
import { isNumbered } from "../orchestrationNumbers.js";
import type { TasksFile } from "../tasksFile.js";
import { tasksFromJson, tasksJson } from "./current/file.js";
import { type IdOf } from "./old/byIds.js";

/** What the tasks file holds of `file`, parsed. */
export const written = (file: TasksFile): Record<string, unknown> =>
  JSON.parse(JSON.stringify(tasksJson(file))) as Record<string, unknown>;

/** `file` as a restart reads it back. */
export const reread = (file: TasksFile): TasksFile =>
  tasksFromJson(written(file));

/** The plan's edges as a person names their ends, each `%1 → %2`. */
export function drawnEdges(file: TasksFile): readonly string[] {
  const plan = planOf(file);
  return file.edges.map(
    ({ from, to }) => `${plan.mark(from)} → ${plan.mark(to)}`,
  );
}

/** Task `id` as a tasks file up to version 11 kept it, with `more` in it. */
export const storedTask = (
  id: number,
  more: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  id,
  title: `T${String(id)}`,
  rev: 1,
  premiseRev: 1,
  pulls: [],
  agents: [],
  createdAt: 1,
  updatedAt: 1,
  ...more,
});

/** Escalation `id` on task `taskId` as a tasks file up to version 11 kept it. */
export const storedEscalation = (
  id: number,
  taskId: number,
  more: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  id,
  taskId,
  title: "q",
  question: { markdown: "b", at: 2 },
  links: [],
  origin: "leader",
  kind: "question",
  recommendation: { text: "r", reversible: true },
  createdAt: 2,
  ...more,
});

/** A tasks file as `version`, up to 11, wrote it: task 1, `more` in it. */
export const storedFile = (
  version: number,
  more: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> => ({
  version,
  nextTask: 2,
  nextEscalation: 1,
  nextGate: 1,
  tasks: [storedTask(1, { title: "A" })],
  escalations: [],
  gates: [],
  edges: [],
  ...more,
});

const KIT_IDS = {
  task: aTaskId,
  escalation: anEscalationId,
  trouble: aTroubleId,
  gate: aGateId,
};

/** The ids a conversion gives, those a test writes. */
export const kitIdOf: IdOf = (kind, number) =>
  isNumbered(number) ? KIT_IDS[kind](number) : number;
