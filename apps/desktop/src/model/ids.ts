import type { Brand } from "./brand.js";
import { DomainErrorCode, invalid } from "./domainError.js";

/**
 * The ids of what DevHub holds (`docs/domain.md`): each a UUID minted once for
 * one thing, under a brand of its own. The runtime value is a plain string, so
 * it is a `Map` key and goes on the wire as it is.
 */
export type WorkspaceId = Brand<string, "WorkspaceId">;
export type AgentId = Brand<string, "AgentId">;
/** Anything a person can look at (`page.ts`). */
export type PageId = Brand<string, "PageId">;
/** A place in a Workspace's layout, whatever page is shown there. */
export type PaneId = Brand<string, "PaneId">;
/** A tab of a Workspace's layout, wherever it stands. */
export type TabId = Brand<string, "TabId">;
/** A split of a tab, whatever is in it. */
export type SplitId = Brand<string, "SplitId">;
/** A process on a pseudo-terminal, by the mark its server has it under. */
export type PtyId = Brand<string, "PtyId">;

/** What the person did in one go, to be told apart from the next. */
export type OperationId = Brand<string, "OperationId">;
/** A question put to the person. */
export type ConfirmationId = Brand<string, "ConfirmationId">;
export type TaskId = Brand<string, "TaskId">;
export type EscalationId = Brand<string, "EscalationId">;
export type TroubleId = Brand<string, "TroubleId">;
export type GateId = Brand<string, "GateId">;

export type Id =
  | WorkspaceId
  | AgentId
  | PageId
  | PaneId
  | TabId
  | SplitId
  | PtyId
  | OperationId
  | ConfirmationId
  | WebSessionId
  | TaskId
  | EscalationId
  | TroubleId
  | GateId;

export type SessionId = Brand<string, "SessionId">;
/** A phone's sign-in, not a conversation (`SessionId`). */
export type WebSessionId = Brand<string, "WebSessionId">;
export type AgentProfileId = Brand<string, "AgentProfileId">;

/** The form of a UUID as DevHub writes one, in lower case: a piece of a pattern. */
export const CANONICAL_UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

const WHOLE_UUID = new RegExp(`^${CANONICAL_UUID}$`, "u");

/** Whose id it is, the place it was read from says (`I`). */
export function isId<I extends Id>(raw: unknown): raw is I {
  return typeof raw === "string" && WHOLE_UUID.test(raw);
}

/** The id written there; undefined: none is. */
export function readId<I extends Id>(raw: unknown): I | undefined {
  return isId<I>(raw) ? raw : undefined;
}

/** For the thing being made now, and for no other. */
export function mintId<I extends Id>(): I {
  // Not `randomUUID`: the phone's page may be no secure context.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((one) => one.toString(16).padStart(2, "0"));
  return [
    hex.slice(0, 4),
    hex.slice(4, 6),
    hex.slice(6, 8),
    hex.slice(8, 10),
    hex.slice(10),
  ]
    .map((part) => part.join(""))
    .join("-") as I;
}

const SLUG_MAX = 64;

export function isSlug(raw: string): boolean {
  return raw.length <= SLUG_MAX && /^[a-z][a-z0-9_-]*$/.test(raw);
}

export const SLUG_WORDS = `英小文字で始まる英小文字・数字・-・_ の ${String(SLUG_MAX)} 文字以内`;

export const isAgentProfileId = (raw: string): raw is AgentProfileId =>
  isSlug(raw);

/** A validated configuration identifier, distinct from a runtime UUID. */
export function agentProfileId(raw: string): AgentProfileId {
  if (!isAgentProfileId(raw)) {
    throw invalid(DomainErrorCode.InvalidId);
  }
  return raw;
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

export function asSessionId(raw: unknown): SessionId | undefined {
  return typeof raw === "string" && isSessionId(raw) ? raw : undefined;
}

export function isSessionId(raw: string): raw is SessionId {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw);
}
