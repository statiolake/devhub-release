/**
 * Which of a tmux server's DevHub sessions are this DevHub's and done, decided
 * without a tmux. What a sweep then does with them is
 * `main/shell/sessionSweep.ts`.
 */

import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { sessionTarget } from "../pty/tmux/names.js";
import { ptyWindowTarget } from "./ptyWindows.js";
import type { MarkedSession, OwnedSessionRecord, StateNames } from "./ports.js";
import { isOurs } from "./owner.js";

export interface SweepAccounting extends StateNames {
	/**
	 * `stateWhole`. False: nothing of one not named here is closed or removed.
	 */
	readonly whole: boolean;
}

/**
 * `held`: the Agents held out of the model because their snapshot's plain-text
 * key could not be moved into the secret store (`heldAgentIds`). Their sessions
 * and host files are kept as they are.
 */
export function sweepAccounting(
	workspaces: Iterable<
		Pick<Workspace, "id"> & { readonly agents: Iterable<Pick<Agent, "id">> }
	>,
	held: Iterable<AgentId>,
	whole: boolean,
): SweepAccounting {
	const ids = new Set<WorkspaceId>();
	const agentIds = new Set<AgentId>(held);
	for (const workspace of workspaces) {
		ids.add(workspace.id);
		for (const agent of workspace.agents) agentIds.add(agent.id);
	}
	return { workspaceIds: ids, agentIds, whole };
}

export function isAccounted(
	session: OwnedSessionRecord,
	accounted: SweepAccounting,
): boolean {
	switch (session.kind) {
		case "scratch":
			// The bootstrap anchor of a server an older build started
			// (`pty/tmux/legacySessions.ts`).
			return false;
		case "workspace":
			return accounted.workspaceIds.has(session.workspaceId);
		case "agent":
			return accounted.agentIds.has(session.agentId);
		case "terminal":
			// An older build's: a Workspace's terminals are its tree's.
			return false;
		// It holds what is accounted for one window at a time.
		case "pty-session":
			return true;
		case "pty":
			if (session.runs.kind !== "terminal")
				return accounted.agentIds.has(session.runs.agentId);
			// One that says no Workspace is not known to be done.
			return (
				session.workspaceId === undefined ||
				accounted.workspaceIds.has(session.workspaceId)
			);
	}
}

/** A PTY by its window: every DevHub's PTYs share its session. */
export const strayName = (record: OwnedSessionRecord): string =>
	record.kind === "pty"
		? `${record.sessionName}:${record.ptyId}`
		: record.sessionName;

export function strayCommands(
	record: OwnedSessionRecord,
): readonly [look: readonly string[], end: readonly string[]] {
	const [end, target] =
		record.kind === "pty"
			? ["kill-window", ptyWindowTarget(record.ptyId)]
			: ["kill-session", sessionTarget(record.sessionName)];
	return [
		["attach-session", "-t", target],
		[end, "-t", target],
	];
}

export interface SweepPlan {
	/** Nothing in its model names them. */
	readonly close: readonly OwnedSessionRecord[];
	/**
	 * Not named, and not known to be done (`SweepAccounting.whole`): left
	 * running.
	 */
	readonly unsure: readonly OwnedSessionRecord[];
	/** From before owners, and named by this DevHub's model. */
	readonly adopt: readonly OwnedSessionRecord[];
	/** Not this DevHub's to close: left running, and said. */
	readonly strays: readonly MarkedSession[];
}

/**
 * Whose sessions a sweep may close: `docs/terminal-mode.md`. Every kind is named in `isAccounted`: a new kind of session is a
 * compile error there, not one silently kept or killed.
 */
export function sweepPlan(
	sessions: readonly MarkedSession[],
	accounted: SweepAccounting,
	owner: string,
): SweepPlan {
	const close: OwnedSessionRecord[] = [];
	const unsure: OwnedSessionRecord[] = [];
	const adopt: OwnedSessionRecord[] = [];
	const strays: MarkedSession[] = [];
	for (const session of sessions) {
		const named = isAccounted(session.record, accounted);
		if (session.owner === owner) {
			if (!named) (accounted.whole ? close : unsure).push(session.record);
		} else if (isOurs(session.owner, owner, named)) {
			adopt.push(session.record);
		} else if (!named) {
			strays.push(session);
		}
		// Another DevHub's session that this model names is an id clash
		// nobody can make (ids are UUIDs): it is left as it is.
	}
	return { close, unsure, adopt, strays };
}
