import type { Brand } from "./brand.js";
import { DomainErrorCode, invalid } from "./domainError.js";

/**
 * The ids of what DevHub holds. An id is a branded string: the brand is what
 * makes a `WorkspaceId` refuse to be an `AgentId` at compile time; the runtime
 * value is a plain string, so it is a `Map` key and serialises to the wire
 * without a conversion step.
 */

export type WorkspaceId = Brand<string, "WorkspaceId">;

export type AgentId = Brand<string, "AgentId">;

/** An earlier session of an Agent's CLI, by the id the CLI gave it (`sessionId`). */
export type SessionId = Brand<string, "SessionId">;

export type AgentProfileId = Brand<string, "AgentProfileId">;

export function isCanonicalUuid(raw: string): boolean {
  return (
    raw.length === 36 &&
    raw === raw.toLowerCase() &&
    [...raw].every((character, index) =>
      index === 8 || index === 13 || index === 18 || index === 23
        ? character === "-"
        : /[0-9a-f]/.test(character),
    )
  );
}

export function uuidId<T extends string>(raw: string): Brand<string, T> {
  if (!isCanonicalUuid(raw)) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw as Brand<string, T>;
}

export const workspaceId = (raw: string): WorkspaceId =>
  uuidId<"WorkspaceId">(raw);

export const agentId = (raw: string): AgentId => uuidId<"AgentId">(raw);

/**
 * An Agent's id in what DevHub wrote down itself: its files, a condition's
 * marks, a pane's origin. A word, the Agent it names perhaps long gone;
 * undefined: none is written there.
 */
export function agentIdWritten(value: unknown): AgentId | undefined {
  return typeof value === "string" && /^\S+$/u.test(value)
    ? (value as AgentId)
    : undefined;
}

const SLUG_MAX = 64;

export function isSlug(raw: string): boolean {
  return raw.length <= SLUG_MAX && /^[a-z][a-z0-9_-]*$/.test(raw);
}

/** What `isSlug` takes. */
export const SLUG_WORDS = `英小文字で始まる英小文字・数字・-・_ の ${String(SLUG_MAX)} 文字以内`;

/** A validated configuration identifier, distinct from a runtime UUID. */
export function agentProfileId(raw: string): AgentProfileId {
  if (!isSlug(raw)) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw as AgentProfileId;
}

/**
 * An earlier session of an Agent's CLI, by the id the CLI gave it — Claude's
 * session id, Codex's thread id — to be resumed. It goes onto a command line
 * as one argument of its own, so one that could read as an option or carry a
 * NUL is refused here.
 */
export function sessionId(raw: unknown): SessionId {
  if (typeof raw !== "string" || !isSessionId(raw)) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw;
}

/** Whether `raw` can be such a session's id. */
export function isSessionId(raw: string): raw is SessionId {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw);
}
