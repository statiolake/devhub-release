/**
 * The Agents value a test draws a part of the screen under: every part the
 * app's provider always has is here with nothing in it (no task on the
 * board, no clone known), and the test gives what it is about.
 */

import { EMPTY_BOARD } from "../../ipc/contract";
import type { AgentsValue } from "./AgentsContext";

/** A part as a test gives it: the real thing, or a stand-in of its shape. */
type Parts = { readonly [K in keyof AgentsValue]?: unknown };

export function agentsValue(parts: Parts = {}): AgentsValue {
  return {
    board: EMPTY_BOARD,
    repositoryStatus: { sequence: 0, workspaces: [] },
    reportFailure: () => undefined,
    answerAgentFailure: () => Promise.resolve(),
    ...parts,
  } as AgentsValue;
}
