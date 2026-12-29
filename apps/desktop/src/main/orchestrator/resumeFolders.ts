/**
 * The folder a stopped Agent's session goes on in, and what of it stands in
 * the way: open in a Workspace, there, or gone and to be checked out again
 * from the one clone it was a worktree of. Read by the resume itself
 * (`devhub --tell agent resume`), once when a task's agent stops
 * (`folderObstacle`), and for the board's pills (`taskAgentObstacle`), so the
 * three cannot disagree.
 *
 * How a worktree is made again is `main/shell/sessionWorktree.ts`'s; the obstacles and
 * their words are `model/resumeObstacle.ts`'s.
 */

import type { pathKindOn } from "../shell/tellOpen.js";
import type { TellWorkspace, TellPorts } from "../cli/tell/ports.js";

import {
	type FolderObstacle,
	type ResumeObstacle,
	recordedRun,
} from "../../model/resumeObstacle.js";
import { stripSlashes } from "../../model/pathNames.js";
import type { TaskAgent } from "../../model/taskAgents.js";
import {
	possibleClonesOf,
	worktreeFolderOf,
	type WorktreeOfClone,
} from "../../model/worktrees.js";
import { folderKey, workspaceAt } from "../../model/location.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { MachineFolder } from "../../model/machineId.js";

export interface ResumeFoldersPorts {
	readonly workspaces: TellPorts["workspaces"];
	/** The configured profiles, by what they are called. */
	profiles(): readonly Pick<AgentProfile, "id" | "displayName">[];
	/** What is at `path` on `machine` now. */
	readonly pathKind: typeof pathKindOn;
	/** The worktree DevHub removed that `folder` was, or was in (`model/removedWorktrees.ts`). */
	removedWorktree(folder: MachineFolder): WorktreeOfClone | undefined;
}

export class ResumeFolders {
	readonly #ports: ResumeFoldersPorts;

	constructor(ports: ResumeFoldersPorts) {
		this.#ports = ports;
	}

	/** The open workspace on this folder, if one is. */
	openAt(folder: MachineFolder): TellWorkspace | undefined {
		return workspaceAt(this.#ports.workspaces(), folder);
	}

	/**
	 * The clones `folder` would be one of DevHub's worktrees of
	 * (`worktreeSiblingPrefix`: `<clone>_<name>`), with the worktree's own
	 * folder: open workspaces' repositories, and folders beside it that are
	 * there and named like one.
	 */
	async clonesFor(folder: MachineFolder): Promise<readonly WorktreeOfClone[]> {
		const removed = this.#ports.removedWorktree(folder);
		if (removed !== undefined) return [removed];
		const found = this.#openClones(folder);
		for (const { clone, worktree } of possibleClonesOf(folder.root)) {
			if (found.has(clone)) continue;
			if ((await this.#ports.pathKind(clone, folder.machine)) === "directory")
				found.set(clone, worktree);
		}
		return [...found].map(([clone, worktree]) => ({ clone, worktree }));
	}

	/**
	 * The open workspaces' repositories the folder would be a worktree of, by
	 * clone, with the worktree's folder: held in memory, nothing asked.
	 */
	#openClones({ machine, root }: MachineFolder): Map<string, string> {
		const found = new Map<string, string>();
		for (const workspace of this.#ports.workspaces()) {
			if (workspace.scratch || workspace.machine !== machine) continue;
			const clone = workspace.repository?.mainWorktree ?? workspace.root;
			const worktree = worktreeFolderOf(clone, root);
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
		const { run, obstacle } = recordedRun(agent);
		if (run === undefined) return obstacle;
		const { session, machine } = run;
		const profile = this.#ports
			.profiles()
			.find((one) => one.id === run.profileId);
		if (profile === undefined)
			return { kind: "profile_gone", profile: run.profileId };
		const root = stripSlashes(run.folder);
		const place = { machine, root };
		if (agent.sessionGone === session)
			return { kind: "session_gone", cli: profile.displayName, folder: root };
		const gone = agent.folderGone;
		if (
			gone === undefined ||
			folderKey(machine, gone.folder) !== folderKey(machine, root) ||
			this.openAt(place) !== undefined
		)
			return undefined;
		if (gone.kind === "folder_file") return { ...gone, folder: root };
		if (this.#ports.removedWorktree(place) !== undefined) return undefined;
		const clones = new Set([
			...gone.clones.map(stripSlashes),
			...this.#openClones(place).keys(),
		]);
		return clones.size === 1
			? undefined
			: { kind: "clone_unknown", folder: root, clones: [...clones] };
	}

	/**
	 * What `folder` is for a stopped task agent to go on in,
	 * asked of the filesystem once, when it stops (`TaskAgent.folderGone`):
	 * a file, or gone with no one clone to make it again; undefined when it
	 * serves (open, there, or made again from the one clone). The checks of
	 * the resume (`cli/tell/verbs/agentResume.ts`, `workPlace`), without `--workspace`.
	 */
	async folderObstacle(
		folder: MachineFolder,
	): Promise<FolderObstacle | undefined> {
		const { machine } = folder;
		const root = stripSlashes(folder.root);
		const place = { machine, root };
		if (this.openAt(place) !== undefined) return undefined;
		const kind = await this.#ports.pathKind(root, machine);
		if (kind === "directory") return undefined;
		if (kind === "file") return { kind: "folder_file", folder: root };
		const clones = await this.clonesFor(place);
		return clones.length === 1
			? undefined
			: {
					kind: "clone_unknown",
					folder: root,
					clones: clones.map((one) => one.clone),
				};
	}
}
