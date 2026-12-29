/**
 * The Agents value a test draws a part of the screen under: every part the
 * app's provider always has is here with nothing in it (no task on the
 * board, no clone known), and the test gives what it is about.
 */

import { GITHUB_IDLE } from "../../model/githubHealth";
import { afterEach } from "vitest";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import { documentModel } from "../model/documentModel";
import type { AgentsValue } from "./AgentsContext";
import type { ConversationAgent } from "./childAgents";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";

/** A part as a test gives it: the real thing, or a stand-in of its shape. */
type Parts = { readonly [K in keyof AgentsValue]?: unknown };

type Dispatch = AgentsValue["dispatch"];

const drawing = new WeakMap<Dispatch, Dispatch>();

/** Whether a document draws what was asked: a test that asks nothing has none. */
let asked = false;

/**
 * `dispatch`, drawn as the document draws it (`DocumentModel.foresee`): what
 * the Orchestrator's pane asks for is shown from the ask on, until the test
 * says what main has (`mainHasSaid`).
 */
function drawn(dispatch: Dispatch): Dispatch {
  let own = drawing.get(dispatch);
  if (own === undefined) {
    own = (intent, ...rest) => {
      asked = true;
      documentModel().foresee(intent, new Promise(() => undefined));
      return dispatch(intent, ...rest);
    };
    drawing.set(dispatch, own);
  }
  return own;
}

/** The snapshot the test gives next is main's word on the Orchestrator's pane. */
export function mainHasSaid(): void {
  if (asked) documentModel().preview({ orchestratorView: null });
  asked = false;
}

/** The document outlives a test: what one asked for is not drawn in the next. */
afterEach(mainHasSaid);

export function agentsValue(parts: Parts = {}): AgentsValue {
  return {
    board: EMPTY_BOARD,
    githubStatus: GITHUB_IDLE,
    usageLimits: { clis: [] },
    repositoryStatus: { workspaces: [] },
    reportFailure: () => undefined,
    answerAgentFailure: () => Promise.resolve(),
    ...parts,
    ...(parts.dispatch === undefined
      ? {}
      : { dispatch: drawn(parts.dispatch as Dispatch) }),
  } as AgentsValue;
}

/** An Agent as its conversation is drawn by: Claude, started and well, unless a case says otherwise. */
export const aConversationAgent = (
  over: Partial<ConversationAgent> = {},
): ConversationAgent => ({
  id: anAgentId("agent-1"),
  workspaceId: aWorkspaceId("workspace-1"),
  name: "Agent 1",
  billingVia: undefined,
  apiAsk: undefined,
  credentialQuestions: undefined,
  cli: "Claude",
  notStarted: undefined,
  notice: undefined,
  filesHere: false,
  ...over,
});
