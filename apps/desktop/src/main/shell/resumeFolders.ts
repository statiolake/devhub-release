/**
 * The folder a stopped Agent's session goes on in, and what of it stands in
 * the way: open in a Workspace, there, or gone and to be checked out again
 * from the one clone it was a worktree of. Read by the resume itself
 * (`devhub --tell agent resume`), once when a task's agent stops
 * (`folderObstacle`), and for the board's pills (`taskAgentObstacle`), so the
 * three cannot disagree.
 *
 * How a worktree is made again is `sessionWorktree.ts`'s; the obstacles and
 * their words are `model/resumeObstacle.ts`'s.
 */

import type { TellWorkspace } from "../cli/tell/ports.js";
import type { FileKind } from "../runtime/runtime.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import type {
	FolderObstacle,
	ResumeObstacle,
} from "../../model/resumeObstacle.js";
import { stripSlashes } from "../../model/pathNames.js";
import type { TaskAgent } from "../../model/taskAgents.js";
import { possibleClonesOf, worktreeFolderOf } from "../../model/worktrees.js";
import type { MachineId } from "../../model/machineId.js";

/** A clone, and the worktree of it that is made again from it. */
export interface WorktreeOfClone {
	readonly root: string;
	readonly worktree: string;
}

export interface ResumeFoldersPorts {
	workspaces(): readonly TellWorkspace[];
	/** The configured profiles, by what they are called. */
	profiles(): readonly { readonly id: string; readonly displayName: string }[];
	/** What is at `path` on `machine` now. */
	pathKind(path: string, machine: MachineId): Promise<FileKind>;
	/** The worktree DevHub removed that `folder` was, or was in (`model/removedWorktrees.ts`). */
	removedWorktree(
		folder: string,
		machine: MachineId,
	): { readonly clone: string; readonly worktree: string } | undefined;
}

export class ResumeFolders {
	readonly #ports: ResumeFoldersPorts;

	constructor(ports: ResumeFoldersPorts) {
		this.#ports = ports;
	}

	/** The open workspace whose folder is `folder` on `machine`, if one is. */
	openAt(folder: string, machine: MachineId): TellWorkspace | undefined {
		const root = stripSlashes(folder);
		return this.#ports
			.workspaces()
			.find(
				(workspace) =>
					workspace.machine === machine &&
					stripSlashes(workspace.root) === root,
			);
	}

	/**
	 * The clones `folder` would be one of DevHub's worktrees of
	 * (`worktreeSiblingPrefix`: `<clone>_<name>`), with the worktree's own
	 * folder: open workspaces' repositories, and folders beside it that are
	 * there and named like one.
	 */
	async clonesFor(
		folder: string,
		machine: MachineId,
	): Promise<readonly WorktreeOfClone[]> {
		const removed = this.#removedClone(folder, machine);
		if (removed !== undefined) return [removed];
		const found = this.#openClones(folder, machine);
		for (const { clone, worktree } of possibleClonesOf(folder)) {
			if (found.has(clone)) continue;
			if ((await this.#ports.pathKind(clone, machine)) === "directory")
				found.set(clone, worktree);
		}
		return [...found].map(([root, worktree]) => ({ root, worktree }));
	}

	/** DevHub removed `folder`: whose it was is on record, whatever it was named. */
	#removedClone(
		folder: string,
		machine: MachineId,
	): WorktreeOfClone | undefined {
		const removed = this.#ports.removedWorktree(folder, machine);
		return removed === undefined
			? undefined
			: { root: removed.clone, worktree: removed.worktree };
	}

	/**
	 * The open workspaces' repositories `folder` would be a worktree of, by
	 * clone, with the worktree's folder: held in memory, nothing asked.
	 */
	#openClones(folder: string, machine: MachineId): Map<string, string> {
		const found = new Map<string, string>();
		for (const workspace of this.#ports.workspaces()) {
			if (workspace.scratch || workspace.machine !== machine) continue;
			const clone = workspace.repository?.mainWorktree ?? workspace.root;
			const worktree = worktreeFolderOf(clone, folder);
			if (worktree !== undefined) found.set(stripSlashes(clone), worktree);
		}
		return found;
	}

	/**
	 * What stands in the way of resuming a task's stopped agent, from its
	 * record and what main holds in memory, never the filesystem or a CLI's
	 * store: where it ran, its CLI, its profile, whether its CLI was found no
	 * longer to keep the session (`sessionGone`) and what its folder was
	 * found to be (`folderGone`) — each asked when it stopped and again when
	 * its resume is asked for, which writes the record. A folder found gone
	 * counts the clones known now too (an open workspace of one, a worktree
	 * DevHub removed), so opening the clone is seen at once. Undefined:
	 * nothing known is in the way. The checks `agent resume %T` makes before
	 * it opens anything, as one answer: the board reads it for each stopped
	 * agent (`TaskAgentWire.obstacle`), so a pill offers no resume known to
	 * be refused.
	 */
	taskAgentObstacle(agent: TaskAgent): ResumeObstacle | undefined {
		const session = agent.sessions.at(-1);
		if (session === undefined) return { kind: "no_session", agent: agent.name };
		if (
			agent.folder === undefined ||
			agent.machine === undefined ||
			agent.profileId === undefined
		)
			return { kind: "place_unknown", agent: agent.name };
		if (!isFollowedKind(agent.kind))
			return { kind: "cli_unresumable", cli: agent.kind ?? "この CLI" };
		const profile = this.#ports
			.profiles()
			.find((one) => one.id === agent.profileId);
		if (profile === undefined)
			return { kind: "profile_gone", profile: agent.profileId };
		const root = stripSlashes(agent.folder);
		if (agent.sessionGone === session)
			return { kind: "session_gone", cli: profile.displayName, folder: root };
		const gone = agent.folderGone;
		if (
			gone === undefined ||
			stripSlashes(gone.folder) !== root ||
			this.openAt(root, agent.machine) !== undefined
		)
			return undefined;
		if (gone.kind === "folder_file") return { ...gone, folder: root };
		if (this.#removedClone(root, agent.machine) !== undefined) return undefined;
		const clones = new Set([
			...gone.clones.map(stripSlashes),
			...this.#openClones(root, agent.machine).keys(),
		]);
		return clones.size === 1
			? undefined
			: { kind: "clone_unknown", folder: root, clones: [...clones] };
	}

	/**
	 * What `folder` is on `machine` for a stopped task agent to go on in,
	 * asked of the filesystem once, when it stops (`TaskAgent.folderGone`):
	 * a file, or gone with no one clone to make it again; undefined when it
	 * serves (open, there, or made again from the one clone). The checks of
	 * the resume (`cli/tell/verbs/agentResume.ts`, `workPlace`), without `--workspace`.
	 */
	async folderObstacle(
		folder: string,
		machine: MachineId,
	): Promise<FolderObstacle | undefined> {
		const root = stripSlashes(folder);
		if (this.openAt(root, machine) !== undefined) return undefined;
		const kind = await this.#ports.pathKind(root, machine);
		if (kind === "directory") return undefined;
		if (kind === "file") return { kind: "folder_file", folder: root };
		const clones = await this.clonesFor(root, machine);
		return clones.length === 1
			? undefined
			: {
					kind: "clone_unknown",
					folder: root,
					clones: clones.map((one) => one.root),
				};
	}
}
