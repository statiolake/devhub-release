/**
 * Which of a tmux server's DevHub sessions are this DevHub's and done, decided
 * without a tmux: what the model accounts for against what each session's
 * markers and owner say. What a sweep of a machine then does with them is
 * `main/shell/sessionSweep.ts`.
 */

import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { sessionTarget } from "../pty/tmux/names.js";
import { ptyWindowTarget } from "./ptyWindows.js";
import type { MarkedSession, OwnedSessionRecord, StateNames } from "./ports.js";
import { isOurs } from "./owner.js";

/** What the model still accounts for, read fresh for every sweep. */
export interface SweepAccounting extends StateNames {
	/**
	 * This run began from the last state saved. False: one not named here is not
	 * known to be gone, and nothing of it is closed or removed.
	 */
	readonly whole: boolean;
}

/**
 * What the sweep accounts for: every Workspace and Agent of the model, and
 * each Agent held out of the model because its snapshot's plain-text key
 * could not be moved into the secret store (`heldAgentIds`): its session and
 * host files are kept as they are.
 */
export function sweepAccounting(
	workspaces: Iterable<
		Pick<Workspace, "id"> & { readonly agents: Iterable<Pick<Agent, "id">> }
	>,
	held: Iterable<AgentId>,
	whole: boolean,
): SweepAccounting {
	const ids = new Set<WorkspaceId>();
	const agents = new Set<AgentId>(held);
	for (const workspace of workspaces) {
		ids.add(workspace.id);
		for (const agent of workspace.agents) agents.add(agent.id);
	}
	return { workspaces: ids, agents, whole };
}

/** Whether the model accounts for a session: its Workspace or its Agent. */
export function isAccounted(
	session: OwnedSessionRecord,
	accounted: SweepAccounting,
): boolean {
	switch (session.kind) {
		case "scratch":
			// The bootstrap anchor of a server an older build started
			// (`pty/tmux/legacySessions.ts`): nothing accounts for it.
			return false;
		case "workspace":
			return accounted.workspaces.has(session.workspaceId);
		case "agent":
			return accounted.agents.has(session.agentId);
		case "terminal":
			// A `tm-` session is an older build's: a Workspace's terminals are its
			// tree's (`docs/decisions/layout.md`), so nothing accounts for it.
			return false;
		// The server's, as Scratch is, and holds what is accounted for one
		// window at a time: never a session to close.
		case "pty-session":
			return true;
		case "pty":
			if (!session.terminal) return accounted.agents.has(session.ptyId);
			// One that says no Workspace is not known to be done.
			return (
				session.workspaceId === undefined ||
				accounted.workspaces.has(session.workspaceId)
			);
	}
}

/** What a session left running is called: a PTY by its window, in the session every DevHub's PTYs share. */
export const strayName = (record: OwnedSessionRecord): string =>
	record.kind === "pty"
		? `${record.sessionName}:${record.ptyId}`
		: record.sessionName;

/** How a person looks at one, and ends that one and no other. */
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

/** What one sweep does with one machine's marked sessions. */
export interface SweepPlan {
	/** This DevHub's, and done: nothing in its model names them. */
	readonly close: readonly OwnedSessionRecord[];
	/** This DevHub's, not named, and not known to be done: left running. */
	readonly unsure: readonly OwnedSessionRecord[];
	/** From before owners, and named by this DevHub's model: made its own. */
	readonly adopt: readonly OwnedSessionRecord[];
	/** Not this DevHub's to close: left running, and said. */
	readonly strays: readonly MarkedSession[];
}

/**
 * What may be closed, decided without a tmux: a session is closed only when
 * it carries this DevHub's owner id (it made it) and its model no longer
 * names it (it is done), which it says only when it began whole
 * (`SweepAccounting.whole`). One another DevHub made — a second Mac on the same
 * host, another profile — is never closed whatever this model says; one from
 * before owners is this DevHub's when its model names it (adopted), and a
 * stray otherwise. Every kind is named in `isAccounted`: a new kind of
 * session is a compile error there, not one silently kept or killed.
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
