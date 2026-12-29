/**
 * Ids as a test writes them (`t1`, `w1`): not of the form DevHub gives one,
 * which nothing under test reads.
 */

import { parseNodeRef, type NodeRef, type NodeText } from "./plan.js";
import type { AttachmentId } from "../ipc/terminal.js";
import type { WebSessionId } from "../main/web/webSessions.js";
import type { BrowserTabId } from "./browserTabId.js";
import type { ConfirmationId } from "./intents.js";
import type { AgentProfileId, AgentId, SessionId, WorkspaceId } from "./ids.js";
import type { PageId } from "./pageId.js";

export const aPageId = (raw: string): PageId => raw as PageId;
export const anAgentId = (raw: string): AgentId => raw as AgentId;
export const aWorkspaceId = (raw: string): WorkspaceId => raw as WorkspaceId;
export const aConfirmationId = (raw: string): ConfirmationId =>
  raw as ConfirmationId;
export const anAgentProfileId = (raw: string): AgentProfileId =>
  raw as AgentProfileId;
export const aSessionId = (raw: string): SessionId => raw as SessionId;
export const anAttachmentId = (raw: string): AttachmentId =>
  raw as AttachmentId;
export const aWebSessionId = (raw: string): WebSessionId => raw as WebSessionId;
export const aBrowserTabId = (raw: number): BrowserTabId => raw as BrowserTabId;

/** The node of the plan `text` names. */
export function aNode(text: NodeText): NodeRef {
  return parseNodeRef(text)!;
}
