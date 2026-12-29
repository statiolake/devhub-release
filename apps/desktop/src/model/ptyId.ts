/** The id of a PTY: its Agent's, or its terminal's page's. It has no other. */

import { isAgentId, type AgentId } from "./ids.js";
import { isPageId, type PageId } from "./pageId.js";

export type PtyId = AgentId | PageId;

/** Whether `raw` is one, in the forms DevHub gives a PTY. */
export function isPtyId(raw: string): raw is PtyId {
  return isAgentId(raw) || isPageId(raw);
}

/** The id a PTY's window is marked with, as its server writes it; undefined: none. */
export function ptyIdWritten(raw: string | undefined): PtyId | undefined {
  return raw !== undefined && /^\S+$/u.test(raw) ? (raw as PtyId) : undefined;
}
