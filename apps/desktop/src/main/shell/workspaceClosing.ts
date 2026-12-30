/**
 * What a close of a Workspace would stop or lose, for the question before it,
 * and then the close itself (`docs/window-and-pages.md`, "A close asks once,
 * then acts").
 */

import { UNSAVED } from "../../model/editorSession.js";
import { machineOf } from "./workspaceMachines.js";
import { closingDeletesWorktree, worktreeOf } from "../../model/worktrees.js";
import type { AppModel } from "../../model/appModel.js";
import type { EffectOf } from "../../model/coordinator.js";
import {
	agentsInspection,
	CLEAN,
	unsavedBeyondTold,
	unsavedEditors,
	type CloseInspectionInputs,
	type ResourceInspection,
	busyIfAny,
	busyCount,
} from "../../model/closeInspection.js";
import type { CloseStep, DiagnosticCode } from "../../model/close.js";
import type { Workspace } from "../../model/workspace.js";
import type { WorkspaceId } from "../../model/ids.js";
import type {
	OperationToken,
	WorktreeDisposition,
} from "../../model/intents.js";
import { closeRemembers } from "../../model/recentlyClosed.js";
import type { RemovedWorktreeRecord } from "../../model/removedWorktrees.js";
import {
	failureText,
	reasonOf,
	workspaceFailure,
} from "../../model/failure.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import { runtimeById, runtimeFor } from "../runtime/registry.js";
import { firstOf } from "../../model/cutText.js";
import { machineCalled } from "../../model/machineName.js";
import { inspectWorkspaceResources } from "./adapters.js";
import {
	CloseTimeout,
	FORCED_STEP_TIMEOUT_MS,
	sessionsLeftRunning,
	sessionsLeftRunningDetail,
	sessionsOn,
	withCloseDeadline,
} from "./cleanupDeadline.js";
import { gitIn, type GitCommandOn } from "./git.js";
import type { LateServices } from "./lateServices.js";
import { noticeAbout, type Notices } from "./notices.js";
import type { Closing, RecentlyClosed } from "./recentlyClosed.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";
import type { Containers } from "./workspaceContainers.js";
import {
	disposeWorktreeFolder,
	looseCommitsIn,
	readWorktreeFolder,
	refuseUntoldCommits,
} from "./worktreeFolder.js";
import { failureReason } from "../failureReason.js";
import type { Operations } from "./operations.js";

export interface WorkspaceClosingPorts {
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly recentlyClosed: RecentlyClosed;
	readonly containers: Containers;
	readonly notices: Notices;
	readonly repositories: () => Pick<RepositoryStatusWatcher, "of">;
	readonly unsaved: EditorHost["unsaved"];
	readonly save: EditorHost["saveUnsaved"];
	readonly gitCommand: GitCommandOn;
	/** Git has forgotten it now. */
	readonly worktreeRemoved: (removed: RemovedWorktreeRecord) => void;
	readonly accept: Operations["accept"];
}

export class WorkspaceClosing {
	readonly #ports: WorkspaceClosingPorts;

	constructor(ports: WorkspaceClosingPorts) {
		this.#ports = ports;
	}

	async inspection(
		workspaceId: WorkspaceId,
		worktree: WorktreeDisposition,
	): Promise<CloseInspectionInputs> {
		const model = this.#ports.model();
		const workspace = model.workspace(workspaceId);
		const agents = (workspace?.agents ?? []).map((agent) => ({
			status: agent.status,
			launch: agent.launch,
			failure: agent.failure,
			reading: agent.reading,
			draftEnds: agent.draftEnds,
			label: agent.name,
		}));
		const stopping = agentsInspection(agents);
		return inspectWorkspaceResources(
			workspaceId,
			this.#ports.services.terminals.adapter,
			stopping,
			unsavedEditors(this.#ports.unsaved(workspaceId)),
			workspace === undefined || worktree === "keep"
				? CLEAN
				: await this.#looseCommits(workspace),
			agents.length - busyCount(stopping),
		);
	}

	async #looseCommits(workspace: Workspace): Promise<ResourceInspection> {
		try {
			const commits = await looseCommitsIn(
				gitIn(
					await this.#ports.gitCommand(runtimeFor(workspace.location)),
					workspace.root,
				),
			);
			return busyIfAny(commits);
		} catch (error: unknown) {
			return {
				kind: "unknown",
				diagnostic: "close_commits_unknown",
				reason: reasonOf(error),
			};
		}
	}

	async inspect({
		token,
		workspaceId,
		worktree,
	}: EffectOf<"inspect_workspace">): Promise<void> {
		const inspection = await this.inspection(workspaceId, worktree);
		this.#ports.accept({
			kind: "workspace_inspection_completed",
			token,
			workspaceId,
			inspection,
		});
	}

	/**
	 * Every step in its order, answered with one outcome.
	 *
	 * **Each step treats "already gone" as success**: a session somebody killed
	 * from outside, a tmux server that is not there, a worktree directory deleted
	 * by hand. So a close repeated after a failure runs the same steps and finds
	 * the finished ones done, and nothing is remembered between attempts.
	 *
	 * What would refuse the worktree's removal is read before anything is stopped,
	 * and again at the removal: an Agent works until its step. The person may type
	 * on while the rest stops, so what is unsaved at the end is asked too.
	 */
	async close({
		token,
		workspaceId,
		worktree,
		looseCommits,
		unsavedEditors: told,
		save,
		force,
	}: EffectOf<"close_workspace">): Promise<void> {
		let step: CloseStep = "editor";
		// What the machine did not answer to stop.
		const leftRunning: string[] = [];
		// Read before the model lets go of it.
		const machine = machineOf(this.#ports.model(), workspaceId);
		const limit = force ? FORCED_STEP_TIMEOUT_MS : undefined;
		/** What by force is gone past: the folder is not deleted after it. */
		let gonePast = false;
		const orPast = async <T>(work: Promise<T>): Promise<T | undefined> => {
			try {
				return await withCloseDeadline(step, work, limit);
			} catch (error: unknown) {
				if (!force) throw error;
				gonePast = true;
				console.error(
					`[devhub] close by force: ${step} did not finish — ${failureText(error)}`,
				);
				return undefined;
			}
		};
		// Read before anything is closed: closing the Workspace is its editor leaving
		// any container it was in.
		const closing = this.#ports.model().workspace(workspaceId);
		const container =
			closing?.container === undefined
				? undefined
				: { location: closing.location, attachment: closing.container };
		let reopenable: Closing | undefined;
		let keptFolder: string | undefined;
		try {
			if (save) await withCloseDeadline(step, this.#ports.save(workspaceId));
			// Read while its Agents still run, and while git still knows a worktree this
			// close deletes.
			const remembers = closeRemembers(
				worktree,
				this.#ports.repositories().of(workspaceId),
			);
			reopenable = remembers.remember
				? await orPast(
						this.#ports.recentlyClosed.closedWorkspaceEntry(
							workspaceId,
							remembers.worktree,
						),
					)
				: undefined;

			if (closing !== undefined && worktree !== "keep") {
				step = "worktree";
				await orPast(
					this.#ports
						.gitCommand(runtimeFor(closing.location))
						.then((git) =>
							refuseUntoldCommits(gitIn(git, closing.root), looseCommits),
						),
				);
			}

			step = "agents";
			await this.#stopSessions(
				step,
				workspaceId,
				() =>
					this.#ports.services.agents.adapter.closeWorkspaceAgents(workspaceId),
				leftRunning,
				force,
			);

			step = "terminal";
			await this.#stopSessions(
				step,
				workspaceId,
				() =>
					this.#ports.services.terminals.adapter.closeWorkspaceTerminals(
						workspaceId,
					),
				leftRunning,
				force,
			);

			step = "editor";
			const typed = unsavedBeyondTold(
				this.#ports.unsaved(workspaceId),
				save ? CLEAN : told,
			);
			if (typed.length > 0 && !force)
				throw workspaceFailure(
					`閉じる途中で、${firstOf(typed)} に${UNSAVED}ができました。保存してから、もう一度閉じてください。`,
				);

			step = "worktree";
			if (!gonePast && !(force && leftRunning.length > 0))
				await orPast(
					this.#disposeWorktree(workspaceId, worktree, looseCommits),
				);
			if (force && worktree !== "keep" && closing !== undefined)
				keptFolder =
					gonePast || leftRunning.length > 0 ? closing.root : undefined;
		} catch (error) {
			// Every way a step can end is a completion: a row that greys out, refuses
			// every operation and never says why is what this prevents.
			this.#fail(
				token,
				workspaceId,
				step,
				error instanceof CloseTimeout ? error.diagnostic : "cleanup_failed",
				error instanceof CloseTimeout
					? undefined
					: failureReason(error, `close: ${step} did not finish`),
			);
			return;
		}
		// Once, after the close: it is a note about a close that finished, not a step
		// that failed.
		if (leftRunning.length > 0 || keptFolder !== undefined) {
			this.#ports.notices.report(
				noticeAbout(
					force ? "closed_with_leftovers" : "workspace_sessions_left_running",
					[
						...(leftRunning.length === 0
							? []
							: [sessionsLeftRunningDetail(leftRunning)]),
						...(keptFolder === undefined
							? []
							: [`ワークツリーのフォルダ ${keptFolder} は削除していません。`]),
					].join(""),
				),
			);
		}
		if (reopenable !== undefined)
			this.#ports.recentlyClosed.rememberClosedEntry(reopenable);
		if (container !== undefined) {
			const down = this.#ports.containers.shutDownContainer(
				workspaceId,
				container.location,
				container.attachment,
			);
			// It says its own failure.
			if (!force) await down;
		}
		this.#ports.accept({
			kind: "workspace_close_completed",
			token,
			workspaceId,
			result: { kind: "closed" },
		});
		if (leftRunning.length > 0 && machine !== undefined)
			this.#ports.services.sweeper.leftOn(machine);
	}

	/**
	 * A step whose subject is on the Workspace's machine. One that did not answer
	 * is gone past, and what is left there is named (`sessionsLeftRunning`); by
	 * force, one that failed any way is.
	 */
	async #stopSessions(
		step: "agents" | "terminal",
		workspaceId: WorkspaceId,
		work: () => Promise<unknown>,
		leftRunning: string[],
		force: boolean,
	): Promise<void> {
		try {
			await withCloseDeadline(
				step,
				work(),
				force ? FORCED_STEP_TIMEOUT_MS : undefined,
			);
		} catch (error: unknown) {
			// With no Workspace in the model there is no machine to name, so that
			// failure stays a failure.
			const machine = machineOf(this.#ports.model(), workspaceId);
			const left =
				machine === undefined
					? undefined
					: force
						? sessionsOn(step, machineCalled(runtimeById(machine).names))
						: sessionsLeftRunning(
								step,
								machineCalled(runtimeById(machine).names),
								error,
							);
			if (left === undefined) throw error;
			console.error(
				`[devhub] close: ${left} could not be stopped — ${failureText(error)}`,
			);
			leftRunning.push(left);
		}
	}

	#fail(
		token: OperationToken,
		workspaceId: WorkspaceId,
		step: CloseStep,
		diagnostic: DiagnosticCode,
		detail?: string,
	): void {
		this.#ports.accept({
			kind: "workspace_close_completed",
			token,
			workspaceId,
			result: {
				kind: "failed",
				step,
				diagnostic,
				...(detail === undefined ? {} : { detail }),
			},
		});
	}

	/**
	 * A folder that is already gone is the state this is trying to reach, but
	 * git's record of it is still there, to be forgotten. So the folder being
	 * absent means prune, not skip.
	 *
	 * **The branch is not touched.** A worktree is a place, a branch is work: it
	 * may be pushed, may have a pull request open against it, and is what links a
	 * Workspace to its Issue.
	 */
	async #disposeWorktree(
		workspaceId: WorkspaceId,
		disposition: WorktreeDisposition,
		looseCommits: ResourceInspection,
	): Promise<void> {
		if (disposition === "keep") return;
		const workspace = this.#ports.model().workspace(workspaceId);
		if (!workspace) return;
		const repository = this.#ports.repositories().of(workspaceId);
		// The folder's own claim is read before anything is removed, because it is
		// the one that survives: `git worktree remove` can delete its administrative
		// record and then fail, after which git's list says nothing and only the
		// `.git` file still knows. A folder that stopped being readable throws here
		// rather than being mistaken for one that is already gone.
		const git = {
			runtime: runtimeFor(workspace.location),
			root: workspace.root,
		};
		const folder = await readWorktreeFolder(git.runtime, git.root);
		const gitSaysWorktree = closingDeletesWorktree(repository, git.root);
		const mainWorktree = gitSaysWorktree
			? worktreeOf(repository)
			: folder?.mainWorktree;
		if (mainWorktree === undefined) {
			// The repository itself, a folder DevHub has not read yet, or a subdirectory
			// of a checkout rather than the checkout.
			throw workspaceFailure(
				"このワークスペースは、DevHub から見えるリポジトリのワークツリーではないため、フォルダは削除していません。フォルダを残して、ワークスペースだけを閉じてください。",
			);
		}
		await disposeWorktreeFolder(
			// The repository's own machine: everything the disposal does goes through
			// this command.
			gitIn(await this.#ports.gitCommand(git.runtime), mainWorktree),
			git.root,
			disposition === "remove-anyway",
			looseCommits,
		);
		const branch = repository?.branch ?? undefined;
		this.#ports.worktreeRemoved({
			machine: workspace.machine,
			repository: mainWorktree,
			path: git.root,
			...(typeof branch === "string" && branch !== "" ? { branch } : {}),
		});
	}
}
