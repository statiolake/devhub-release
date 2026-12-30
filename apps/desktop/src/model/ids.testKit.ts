/**
 * Ids as a test writes them. A UUID that tells its number where a file or the
 * wire is read back by its form; `t1`, `w1` where nothing reads the form.
 */

import type { MarkedNode } from "../ipc/orchestratorBoard.js";
import type { AttachmentId } from "../ipc/terminal.js";
import type { WebSessionId } from "../main/web/webSessions.js";
import type {
  AgentId,
  AgentProfileId,
  ConfirmationId,
  EscalationId,
  GateId,
  OperationId,
  PageId,
  PaneId,
  PtyId,
  SessionId,
  SplitId,
  TabId,
  TaskId,
  TroubleId,
  WorkspaceId,
} from "./ids.js";
import type {
  EscalationNumber,
  GateNumber,
  TaskNumber,
  TroubleNumber,
} from "./orchestrationNumbers.js";
import { gateMark, taskMark } from "./orchestrationNumbers.js";
import type { ExtensionKey } from "./page.js";
import { gateRef, type NodeRef, taskRef } from "./plan.js";

export const aPageId = (raw: string): PageId => raw as PageId;
export const aPaneId = (raw: string): PaneId => raw as PaneId;
export const aTabId = (raw: string): TabId => raw as TabId;
export const aSplitId = (raw: string): SplitId => raw as SplitId;
export const aPtyId = (raw: string): PtyId => raw as PtyId;
export const anAgentId = (raw: string): AgentId => raw as AgentId;
export const aWorkspaceId = (raw: string): WorkspaceId => raw as WorkspaceId;
export const aConfirmationId = (raw: string): ConfirmationId =>
  raw as ConfirmationId;
export const anOperationId = (raw: string): OperationId => raw as OperationId;
export const anAgentProfileId = (raw: string): AgentProfileId =>
  raw as AgentProfileId;
export const aSessionId = (raw: string): SessionId => raw as SessionId;
export const anAttachmentId = (raw: string): AttachmentId =>
  raw as AttachmentId;
export const aWebSessionId = (raw: string): WebSessionId => raw as WebSessionId;
export const anExtension = (raw: string): ExtensionKey => raw as ExtensionKey;

/** The same for the same name, and of a real one's form. */
export function aPtyNamed(name: string): PtyId {
  const hex = [...name]
    .map((letter) => letter.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("")
    .padEnd(30, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(12, 15)}-8${hex.slice(15, 18)}-${hex.slice(18, 30)}` as PtyId;
}

const numbered = (kind: string, number: number): string =>
  `${kind}0000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const aTaskId = (number: number) => numbered("a", number) as TaskId;
export const anEscalationId = (number: number) =>
  numbered("e", number) as EscalationId;
/** For a page read back from a file or a command line. */
export const aNumberedPageId = (number: number) =>
  numbered("d", number) as PageId;
/** For one typed on a command line, which knows an id by its form. */
export const aNumberedPaneId = (number: number) =>
  numbered("1", number) as PaneId;
/** For one tmux or a file names. */
export const aNumberedPtyId = (number: number) =>
  numbered("2", number) as PtyId;
export const aNumberedAgentId = (number: number) =>
  numbered("3", number) as AgentId;
export const aNumberedWorkspaceId = (number: number) =>
  numbered("f", number) as WorkspaceId;
export const aTroubleId = (number: number) =>
  numbered("b", number) as TroubleId;
export const aGateId = (number: number) => numbered("c", number) as GateId;

export const aTaskNumber = (number: number) => number as TaskNumber;
export const anEscalationNumber = (number: number) =>
  number as EscalationNumber;
export const aTroubleNumber = (number: number) => number as TroubleNumber;
export const aGateNumber = (number: number) => number as GateNumber;

/** The number a test's id was written with. */
export function numberOf(id: TaskId): TaskNumber;
export function numberOf(id: EscalationId): EscalationNumber;
export function numberOf(id: TroubleId): TroubleNumber;
export function numberOf(id: GateId): GateNumber;
export function numberOf(id: string): number {
  return Number(id.slice(-12));
}

/** `t1` is task 1, `g2` gate 2. */
export function aNode(text: `${"t" | "g"}${number}`): NodeRef {
  const number = Number(text.slice(1));
  return text.startsWith("t")
    ? taskRef(aTaskId(number))
    : gateRef(aGateId(number));
}

export const aMarkedNode = (text: `${"t" | "g"}${number}`): MarkedNode => ({
  ref: aNode(text),
  mark: markOf(aNode(text)),
});

/** What a person calls the node a test's id is of. */
export const markOf = (ref: NodeRef): string =>
  ref.kind === "task" ? taskMark(numberOf(ref.id)) : gateMark(numberOf(ref.id));
