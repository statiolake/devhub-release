/**
 * Closing a Workspace: what it holds that a close would stop or lose, for the
 * question before it, and then each thing it takes away, in order: its Agents,
 * its terminals, its worktree where the person said so, its container.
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
	sessionsLeftRunning,
	sessionsLeftRunningDetail,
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
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly recentlyClosed: RecentlyClosed;
	readonly containers: Containers;
	readonly notices: Notices;
	/** What git last said of a Workspace's folder. */
	readonly repositories: () => Pick<RepositoryStatusWatcher, "of">;
	/** The files changed and not saved in a Workspace's Editors. */
	readonly unsaved: EditorHost["unsaved"];
	/** Write every one of them; rejects, with which, when one was not. */
	readonly save: EditorHost["saveUnsaved"];
	/** `git` on a machine. */
	readonly gitCommand: GitCommandOn;
	/** A worktree git has forgotten now, to be kept in the state. */
	readonly worktreeRemoved: (removed: RemovedWorktreeRecord) => void;
	readonly accept: Operations["accept"];
}

/** Closing a Workspace: what would be asked first, and the close itself. */
export class WorkspaceClosing {
	readonly #ports: WorkspaceClosingPorts;

	constructor(ports: WorkspaceClosingPorts) {
		this.#ports = ports;
	}

	/**
	 * What a close of this Workspace that does `worktree` with its folder would
	 * ask about: the close sheet's rows. The coordinator's inspection and
	 * `--tell workspace close` both read it.
	 */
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
			// Only the Agents that stopping would interrupt: an idle one is not a
			// reason to ask anything, and the close stops it on the way out. The
			// rule is `agentsInspection`'s, and it is the same one `Cmd+Q X` on a
			// single Agent reads.
			stopping,
			// The Editor page's modified buffers (`docs/editor.md`, "Closing
			// with unsaved buffers").
			unsavedEditors(this.#ports.unsaved(workspaceId)),
			workspace === undefined || worktree === "keep"
				? CLEAN
				: await this.#looseCommits(workspace),
			agents.length - busyCount(stopping),
		);
	}

	/** The commits no branch has that go with a Workspace's worktree. */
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
			type: "workspace_inspection_completed",
			token,
			workspaceId,
			inspection,
		});
	}

	/**
	 * Run the whole close, in order, and answer with one outcome.
	 *
	 * The rule is `Coordinator.closeWorkspace`'s; this is the environment half
	 * of it. Two things are load-bearing here.
	 *
	 * **Every step treats "already gone" as success.** A `kill-session`
	 * on a session somebody killed from outside, a whole tmux server that is not
	 * there, a view whose renderer already died, a worktree directory that has
	 * been deleted by hand — all of them are the state the step was trying to
	 * reach. That is what makes repeating the close after a failure correct: it
	 * runs the same steps and finds the finished ones done. Nothing is
	 * remembered between attempts, deliberately.
	 *
	 * A step that genuinely fails stops the close there and names itself. Each
	 * has one deadline (`withCloseDeadline`), so a process that has stopped
	 * answering cannot hang the close for ever.
	 *
	 * What would refuse the worktree's removal for what nobody was told of
	 * (`looseCommits`: what they were) is read before anything is stopped, and
	 * again at the removal: an Agent works until its step.
	 *
	 * `save`: the Editor's unsaved files are written first (保存して閉じる), and
	 * one not written stops the close there, everything still open. The person
	 * may type on while the rest stops: what is unsaved at the end and was in
	 * no answer (`unsavedEditors`: what they were told of) stops the close too.
	 */
	async close({
		token,
		workspaceId,
		worktree,
		looseCommits,
		unsavedEditors: told,
		save,
	}: EffectOf<"close_workspace">): Promise<void> {
		let step: CloseStep = "editor";
		// What the close could not stop, because the machine it is on did not
		// answer. Collected rather than thrown; see `stopSessions`.
		const leftRunning: string[] = [];
		// Where the editor was, read before anything is closed: closing the
		// Workspace is its editor leaving any container it was in.
		const closing = this.#ports.model().workspace(workspaceId);
		// Its container, as attached when the close began: what the close's
		// `shutdownAction` is about.
		const container =
			closing?.container === undefined
				? undefined
				: { location: closing.location, attachment: closing.container };
		let reopenable: Closing | undefined;
		try {
			if (save) await withCloseDeadline(step, this.#ports.save(workspaceId));
			// What reopening it needs, its Agents' sessions included, read
			// while they are still running. A worktree this close deletes is
			// remembered as its branch, read now while git still knows it,
			// and made again by the reopen (`closeRemembers`).
			const remembers = closeRemembers(
				worktree,
				this.#ports.repositories().of(workspaceId),
			);
			reopenable = remembers.remember
				? await this.#ports.recentlyClosed.closedWorkspaceEntry(
						workspaceId,
						remembers.worktree,
					)
				: undefined;

			if (closing !== undefined && worktree !== "keep") {
				step = "worktree";
				await withCloseDeadline(
					step,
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
			);

			step = "editor";
			const typed = unsavedBeyondTold(
				this.#ports.unsaved(workspaceId),
				save ? CLEAN : told,
			);
			if (typed.length > 0)
				throw workspaceFailure(
					`閉じる途中で、${firstOf(typed)} に${UNSAVED}ができました。保存してから、もう一度閉じてください。`,
				);

			step = "worktree";
			await withCloseDeadline(
				step,
				this.#disposeWorktree(workspaceId, worktree, looseCommits),
			);
		} catch (error) {
			// Every way a step can end is a completion. A step that threw and a
			// step that never answered both land here as a close that failed at a
			// named step, because the alternative — a row that greys out,
			// breathes, refuses every operation and never stops, with nothing on
			// screen saying why — is the trouble this exists to prevent.
			// The person's words of what failed (`failureReason`), the only
			// reader the row and the page have: the difference between "A
			// cleanup step did not finish" and "fatal: '…' contains modified or
			// untracked files, use --force to delete it". A step that ran out of
			// time is said by its diagnostic.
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
		// Once, and after the close rather than during it, because it is a note
		// about a close that finished — not a step that failed. It goes down the
		// same path every other failure the person sees goes down, so there is
		// one alert to read and one to dismiss.
		if (leftRunning.length > 0) {
			this.#ports.notices.report(
				noticeAbout(
					"workspace_sessions_left_running",
					sessionsLeftRunningDetail(leftRunning),
				),
			);
		}
		// Before the completion, whose persist writes it down with the rest.
		if (reopenable !== undefined)
			this.#ports.recentlyClosed.rememberClosedEntry(reopenable);
		if (container !== undefined) {
			await this.#ports.containers.shutDownContainer(
				workspaceId,
				container.location,
				container.attachment,
			);
		}
		this.#ports.accept({
			type: "workspace_close_completed",
			token,
			workspaceId,
			result: { kind: "closed" },
		});
	}

	/**
	 * A close step that stops sessions on the workspace's machine.
	 *
	 * The two of them — Agents and terminals — are the steps whose subject is
	 * on another computer, and they are the two that used to strand a row. A
	 * close would stop at `terminal` with `DevHub cannot reach <host>`, and the
	 * workspace stayed in the list, greyed out, refusing every operation,
	 * for ever: repeating the close asked the same unreachable machine the same
	 * question.
	 *
	 * The rule — *as few resources as possible left behind, but
	 * the close always completes*. A machine that does not answer cannot have
	 * anything stopped on it, and waiting does not change that; so the close
	 * goes on, DevHub forgets the workspace, and the sessions are named out
	 * loud instead of being lost silently — see `sessionsLeftRunning` for what
	 * is and is not promised about them afterwards.
	 *
	 * Only "the machine did not answer" is continued past. A tmux that answered
	 * and refused, or a step that ran out of its deadline while the host was
	 * up, is a failure about DevHub's own work and still stops the close —
	 * those are the ones a person can act on by trying again.
	 */
	async #stopSessions(
		step: CloseStep,
		workspaceId: WorkspaceId,
		work: () => Promise<unknown>,
		leftRunning: string[],
	): Promise<void> {
		try {
			await withCloseDeadline(step, work());
		} catch (error: unknown) {
			// A workspace the model no longer has is one nothing can be reported
			// about — there is no machine to name — so that failure stays a
			// failure rather than becoming a note with a hole in it.
			const machine = machineOf(this.#ports.model(), workspaceId);
			const left =
				machine === undefined
					? undefined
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
			type: "workspace_close_completed",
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
	 * Do what the person said about the folder, if they said anything.
	 *
	 * The answer arrived with the close. `remove-anyway` is the only thing that
	 * forces, and it is only ever reached through the question that named what
	 * would be destroyed; `remove` lets git refuse, because DevHub's idea of
	 * "clean" is a poll up to a minute old and git is the authority.
	 *
	 * A directory that is already gone is the state this is trying to reach, so
	 * it is not a failure — but git's administrative record for it is still
	 * there, and leaving that behind is what makes the next `worktree add` on
	 * the same path refuse. So the folder being absent means prune, not skip.
	 *
	 * **The branch is not touched.** A worktree is a *place*; a branch is
	 * *work*. Removing the place must not destroy the work — it may be pushed,
	 * may have a pull request open against it, and is the whole of what links a
	 * workspace to its Issue. Somebody who wants it gone runs `git branch -d`,
	 * where git refuses if it is unmerged.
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
		// The folder's own claim, read before anything is removed. It is asked
		// first because it is the claim that survives: `git worktree remove` can
		// delete its administrative record and then fail, after which git's list
		// says nothing and only the `.git` file still knows. It is also what the
		// fallback below is allowed to delete, and a folder that stopped being
		// readable throws from here rather than being mistaken for one that is
		// already gone.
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
			// The repository itself, a folder DevHub has not read yet, or a
			// subdirectory of a checkout rather than the checkout. Removing a
			// repository is not what this is for, removing the checkout
			// somebody's row happens to sit inside is not either, and guessing is
			// not either.
			throw workspaceFailure(
				"このワークスペースは、DevHub から見えるリポジトリのワークツリーではないため、フォルダは削除していません。フォルダを残して、ワークスペースだけを閉じてください。",
			);
		}
		await disposeWorktreeFolder(
			// The repository's own machine. Everything the disposal does — the
			// probe, `git worktree remove`, the prune, the folder removal — goes
			// through the runtime on this command, so a worktree of a repository
			// on a host is removed there and not looked for here.
			gitIn(await this.#ports.gitCommand(git.runtime), mainWorktree),
			git.root,
			disposition === "remove-anyway",
			looseCommits,
		);
		// git has forgotten the worktree now: which clone it was of, and on
		// which branch, is written down for the listings of its sessions
		// (`model/removedWorktrees.ts`).
		const branch = repository?.branch ?? undefined;
		this.#ports.worktreeRemoved({
			machine: workspace.machine,
			repository: mainWorktree,
			path: git.root,
			...(typeof branch === "string" && branch !== "" ? { branch } : {}),
		});
	}
}
