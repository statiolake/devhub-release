/**
 * What a condition DevHub keeps is about (`docs/orchestrator.md`, "The
 * ledger"): a task, an agent, a gate, an Issue or pull request, or DevHub
 * itself. The one vocabulary of subjects: the ledger's rows
 * (`model/row.ts`) and the dispatcher's one line per subject
 * (`subjectOf`) both write it with `subjectKey`, and nothing else spells
 * one by hand.
 *
 * Pure.
 */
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
  /** An Issue or a pull request, by its key (`owner/repo#N`, a URL key). */
  | { readonly kind: "item"; readonly key: string }
  | { readonly kind: "devhub" };

/** `task 12`, `agent <id>`, `gate 4`, `item <key>`, `devhub`. */
export function subjectKey(subject: Subject): string {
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

/** The key of what is about DevHub itself, or no one thing. */
export const DEVHUB_SUBJECT = subjectKey({ kind: "devhub" });

/** A key `subjectKey` wrote, read back; undefined: not one. */
export function parseSubject(key: string): Subject | undefined {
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
      return { kind, key: rest };
    default:
      return undefined;
  }
}

/** Task `id`'s subject key. */
export function taskSubject(id: TaskId): string {
  return subjectKey({ kind: "task", id });
}
