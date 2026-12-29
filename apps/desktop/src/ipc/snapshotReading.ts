/**
 * What is read off the snapshot by more than one part of the window.
 */

import type { AgentId, WorkspaceId } from "../model/ids.js";
import { workspaceHolding } from "../model/workspaceHolding.js";
import {
	type AppLoadState,
	type AgentWire,
	type AppSnapshotWire,
	type WorkspaceWire,
} from "./appShell.js";

/** The open Workspace with this id. */
export function workspaceById(
	snapshot: AppSnapshotWire | undefined,
	workspaceId: WorkspaceId,
): WorkspaceWire | undefined {
	return snapshot?.workspaces.find((workspace) => workspace.id === workspaceId);
}

/** The Workspace this Agent is in. */
export function workspaceOfAgent(
	snapshot: AppSnapshotWire | undefined,
	agentId: AgentId | undefined,
): WorkspaceWire | undefined {
	return snapshot && workspaceHolding(snapshot.workspaces, agentId);
}

/** The Agent with this id, in whichever Workspace it is. */
export function agentById(
	snapshot: AppSnapshotWire | undefined,
	agentId: AgentId | undefined,
): AgentWire | undefined {
	return workspaceOfAgent(snapshot, agentId)?.agents.find(
		(agent) => agent.id === agentId,
	);
}

/** Every open Agent, Workspace by Workspace. */
export function agentsOf<A>(snapshot: {
	readonly workspaces: readonly { readonly agents: readonly A[] }[];
}): readonly A[] {
	return snapshot.workspaces.flatMap((workspace) => workspace.agents);
}

/**
 * What a page has been told of the app, or undefined while it is still being
 * told (a sheet can be drawn before it is): not told of a thing is never read
 * as its being gone, or a sheet would close on the frame it opens.
 */
export function snapshotIn(
	state: AppLoadState | undefined,
): AppSnapshotWire | undefined {
	return state?.status === "ready" ? state.snapshot : undefined;
}
