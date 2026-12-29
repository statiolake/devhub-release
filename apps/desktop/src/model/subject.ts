/**
 * What a condition DevHub keeps is about (`docs/orchestrator.md`, "The
 * ledger"): a task, an agent, a gate, an Issue or pull request, or DevHub
 * itself. The one vocabulary of subjects: the ledger's rows
 * (`model/row.ts`) and the dispatcher's one line per subject
 * (`subjectOf`) both hold it, and nothing spells its text but
 * `subjectKey`.
 *
 * Pure.
 */
import type { Brand } from "./brand.js";
import { type GitHubItemId, linkId } from "./github.js";
import { agentIdWritten, type AgentId } from "./ids.js";
import {
  gateId,
  type TaskId,
  taskId,
  type GateId,
  isNumbered,
} from "./orchestrationIds.js";

export type Subject =
  | { readonly kind: "task"; readonly id: TaskId }
  | { readonly kind: "agent"; readonly id: AgentId }
  | { readonly kind: "gate"; readonly id: GateId }
  /** An Issue or a pull request, by its id. */
  | { readonly kind: "item"; readonly key: GitHubItemId }
  | { readonly kind: "devhub" };

/**
 * A subject as its one text, by which subjects are compared, looked up, said
 * in a log and stored: `task 12`, `agent <id>`, `gate 4`, `item <key>`,
 * `devhub`. Only a stored one is read back (`readSubject`).
 */
export type SubjectKey = Brand<string, "SubjectKey">;

export function subjectKey(subject: Subject): SubjectKey {
  return keyText(subject) as SubjectKey;
}

function keyText(subject: Subject): string {
  switch (subject.kind) {
    case "task":
    case "gate":
      return `${subject.kind} ${String(subject.id)}`;
    case "agent":
      return `agent ${subject.id}`;
    case "item":
      return `item ${subject.key}`;
    case "devhub":
      return "devhub";
  }
}

/** Whether two are one subject. */
export function sameSubject(a: Subject, b: Subject): boolean {
  return subjectKey(a) === subjectKey(b);
}

/** Of what is about DevHub itself, or no one thing. */
export const DEVHUB_SUBJECT: Subject = { kind: "devhub" };

/** The subject a stored `key` names; undefined: it names none. */
export function readSubject(key: unknown): Subject | undefined {
  if (typeof key !== "string") return undefined;
  if (key === "devhub") return { kind: "devhub" };
  const at = key.indexOf(" ");
  if (at <= 0) return undefined;
  const kind = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (rest === "") return undefined;
  switch (kind) {
    case "task":
    case "gate": {
      const id = Number(rest);
      return isNumbered(id) && String(id) === rest
        ? kind === "task"
          ? { kind, id: taskId(id) }
          : { kind, id: gateId(id) }
        : undefined;
    }
    case "agent": {
      const id = agentIdWritten(rest);
      return id === undefined ? undefined : { kind, id };
    }
    case "item":
      return { kind, key: linkId(rest) };
    default:
      return undefined;
  }
}

/** Task `id` as a subject. */
export function taskSubject(id: TaskId): Subject {
  return { kind: "task", id };
}

/** Whether `subject` is task `id`. */
export function isTask(subject: Subject, id: TaskId): boolean {
  return subject.kind === "task" && subject.id === id;
}
