/**
 * What a condition DevHub keeps is about (`docs/orchestrator.md`, "The
 * ledger"). The one vocabulary of subjects: the ledger's rows (`model/row.ts`)
 * and the dispatcher's one line per subject (`subjectOf`) both hold it, and
 * nothing spells its text but `subjectKey`.
 */
import type { Brand } from "./brand.js";
import { type GitHubItemId, linkId } from "./github.js";
import { type AgentId, type GateId, type TaskId, readId } from "./ids.js";

export type Subject =
  | { readonly kind: "task"; readonly id: TaskId }
  | { readonly kind: "agent"; readonly id: AgentId }
  | { readonly kind: "gate"; readonly id: GateId }
  | { readonly kind: "item"; readonly key: GitHubItemId }
  | { readonly kind: "devhub" };

/**
 * A subject as its one text, by which subjects are compared, looked up, said in
 * a log and stored. Only a stored one is read back (`readSubject`).
 */
export type SubjectKey = Brand<string, "SubjectKey">;

export function subjectKey(subject: Subject): SubjectKey {
  return keyText(subject) as SubjectKey;
}

function keyText(subject: Subject): string {
  switch (subject.kind) {
    case "task":
    case "gate":
    case "agent":
      return `${subject.kind} ${subject.id}`;
    case "item":
      return `item ${subject.key}`;
    case "devhub":
      return "devhub";
  }
}

export function sameSubject(a: Subject, b: Subject): boolean {
  return subjectKey(a) === subjectKey(b);
}

/** Of what is about DevHub itself, or no one thing. */
export const DEVHUB_SUBJECT: Subject = { kind: "devhub" };

export function readSubject(key: unknown): Subject | undefined {
  if (typeof key !== "string") return undefined;
  if (key === "devhub") return { kind: "devhub" };
  const at = key.indexOf(" ");
  if (at <= 0) return undefined;
  const kind = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (rest === "") return undefined;
  switch (kind) {
    case "task": {
      const id = readId<TaskId>(rest);
      return id === undefined ? undefined : { kind, id };
    }
    case "gate": {
      const id = readId<GateId>(rest);
      return id === undefined ? undefined : { kind, id };
    }
    case "agent": {
      const id = readId<AgentId>(rest);
      return id === undefined ? undefined : { kind, id };
    }
    case "item":
      return { kind, key: linkId(rest) };
    default:
      return undefined;
  }
}

export function taskSubject(id: TaskId): Subject {
  return { kind: "task", id };
}

export function isTask(subject: Subject, id: TaskId): boolean {
  return subject.kind === "task" && subject.id === id;
}
