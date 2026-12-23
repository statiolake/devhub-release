/**
 * Ids as a test writes them (`t1`, `w1`): not of the form DevHub gives one,
 * which nothing under test reads.
 */

import type { AgentId, WorkspaceId } from "./ids.js";
import type { PageId } from "./pageId.js";

export const aPageId = (raw: string): PageId => raw as PageId;
export const anAgentId = (raw: string): AgentId => raw as AgentId;
export const aWorkspaceId = (raw: string): WorkspaceId => raw as WorkspaceId;
