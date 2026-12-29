import { addRunningAgent, codex } from "./agents.testKit.js";
import { AppModel, type AppSnapshot } from "./appModel.js";
import { agentId, workspaceId, type AgentId } from "./ids.js";
import { Workspace } from "./workspace.js";
import { freshState, type PersistedAppState } from "./stateRecord.js";
import { applySnapshot } from "./stateProjection.js";
import { localWorkspace, scratchModel } from "./workspaces.testKit.js";

/**
 * Today's Scratch, as a launch hands it to `hydrateModel`: a Workspace for
 * the day's folder with an id nobody has used.
 *
 * The populated model below is made with `/dev/a` as its Scratch, so a state
 * written from it names that folder and hydrating it with this day finds it
 * — which keeps every record where the rest of this file expects it.
 */
const TODAY_PATH = "/dev/a";
export function today(path: string = TODAY_PATH): Workspace {
  return localWorkspace(path);
}

export const WS_A = workspaceId("550e8400-e29b-41d4-a716-446655440000");
export const WS_B = workspaceId("550e8400-e29b-41d4-a716-446655440001");
export const AG_A = agentId("550e8400-e29b-41d4-a716-4466554400a0");
export const AG_B = agentId("550e8400-e29b-41d4-a716-4466554400a1");

/** The same state with nothing left in it, which is still a valid state. */
export function emptied(state: PersistedAppState): PersistedAppState {
  return {
    ...state,
    workspaces: [],
    navigation: {},
    sidebar: { ...state.sidebar },
  };
}

export function populatedModel(): AppModel {
  const model = new AppModel(localWorkspace("/dev/a", WS_A));
  model.addWorkspace(localWorkspace("/dev/b", WS_B));
  addRunningAgent(model, WS_A, AG_A, codex);
  return model;
}

/** The state a DevHub with no file writes `snapshot` as. */
export function stateFromSnapshot(snapshot: AppSnapshot): PersistedAppState {
  return applySnapshot(freshState(), snapshot);
}

/** The state of a first start as its file has it, for a test to spoil. */
export const freshDocument = (): Record<string, unknown> =>
  JSON.parse(JSON.stringify(freshState())) as Record<string, unknown>;

/** A model whose one Agent, `id` of `profile`, runs in its Scratch. */
export function modelWithAgent(
  id: AgentId,
  profile: Parameters<typeof addRunningAgent>[3],
): AppModel {
  const model = scratchModel();
  addRunningAgent(model, model.scratchWorkspaceId, id, profile);
  return model;
}
