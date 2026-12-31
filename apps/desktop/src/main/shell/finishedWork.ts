/**
 * What is stopped, closed and removed once work is over
 * (`docs/orchestrator.md`, "Completion", "Deleting a task" and "Done is not a
 * lane").
 *
 * Which task ends, and when, is the orchestrator's (`OrchestratorService`); how
 * a Workspace closes is the controller's, the same as from the window.
 */

import { agentOfTask } from "../../model/taskAgents.js";
import type { AgentId, PtyId, TaskId, WorkspaceId } from "../../model/ids.js";
import { onceSoon } from "./onceSoon.js";
import {
	type WorkspaceRepositories,
	repositoryOf,
} from "../../model/workspaceRepository.js";
import { taskMark, taskTag } from "../../model/orchestrationNumbers.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { workspaceAt } from "../../model/location.js";
import { leftOpen, type AnsweredCloses } from "./answeredCloses.js";
import type { Notices } from "./notices.js";
import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import { agentAtTurn } from "../../model/agentStatus.js";
import { beingClosed, isClosing } from "../../model/close.js";
import { LOOSE_COMMITS } from "../../model/workAtRisk.js";
import {
	closingDeletesWorktree,
	DELETE_A_KEPT_WORKTREE,
} from "../../model/worktrees.js";
import { requestedLocation, whereRequested } from "../../model/intents.js";
import {
	orchestratorsAgent,
	sidebarWorkspaces,
} from "../../model/sidebarOrder.js";
import { drawnStatus } from "../../model/drawnAgent.js";
import { AutoCloser } from "../orchestrator/autoClose.js";
import type { DoneWorkspace } from "../../model/doneWorkspace.js";
import { UnheldCloser } from "./unheldWorkspaces.js";
import { unheldWorkspaces } from "../../model/unheldWorkspaces.js";
import type { AppModel } from "../../model/appModel.js";
import { failureText, asError } from "../../model/failure.js";
import type { Questions } from "../questions/questions.js";
import {
	checkTaskWorktrees,
	filesLeft,
	readLeftovers,
	readTaskWorktrees,
	type WorktreeLeftovers,
	type WorktreeToRead,
} from "../orchestrator/taskWorktrees.js";
import type {
	OrchestratorService,
	OrchestratorServicePorts,
	TaskWork,
} from "../orchestrator/orchestratorService.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import {
	placeOfTask,
	placesOfTask,
	type PlacesNow,
} from "../../model/worktreesOfTask.js";
import {
	type Leftover,
	type Task,
	type TaskWorktree,
	leftoversText,
} from "../../model/tasks.js";
import { runtimeById, runtimeFor } from "../runtime/registry.js";
import { madeForOrchestrator, readChanges } from "./gitReadings.js";
import { folderIsDirectory } from "./folderThere.js";
import { gitIn, type GitCommandOn, type GitIn } from "./git.js";
import { disposeWorktreeFolder, readWorktreeFolder } from "./worktreeFolder.js";
import { looseTold } from "../../model/looseCommits.js";
import {
	deletionConfirm,
	type KeptWorktree,
} from "../orchestrator/taskDeletion.js";
import { Refusal } from "../../model/refusal.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { WorkspaceClosingPorts } from "./workspaceClosing.js";
import type { HandOver } from "./handOver.js";
import { countedWords } from "../../model/amounts.js";

const stayedWords = (root: string, reason: string): string =>
	`ワークスペース ${root} は残した（${reason}）`;

/**
 * The done sweep's closes of one moment are one notice: how long it waits for
 * the rest.
 */
const KEPT_SAID_AFTER_MS = 2_000;

/** What a close DevHub makes by itself may end, whoever made the folder. */
const PROGRAMS_ONLY = {
	agents: false,
	terminalProcesses: true,
	unsavedEditors: false,
} as const;

export interface FinishedWorkPorts {
	readonly model: () => AppModel;
	/** As the last poll read them. */
	readonly repositories: () => WorkspaceRepositories;
	readonly orchestrator: () => OrchestratorService | undefined;
	/** Refuses, in words, while it is not running yet. */
	readonly requireOrchestrator: () => OrchestratorService;
	/** Refused in words with it. */
	readonly tasks: () => Pick<
		TaskStore,
		"task" | "requireTask" | "tasks" | "agentRanIn"
	>;
	readonly unsaved: EditorHost["unsaved"];
	/** None: the terminal is the person's. */
	readonly openedBy: (ptyId: PtyId) => string | undefined;
	readonly gitCommand: GitCommandOn;
	readonly acts: Pick<AnsweredCloses, "closeAgent" | "closeWorkspace">;
	readonly releaseWorkspace: HandOver["releaseWorkspace"];
	/** Refuses when it could not be written. */
	readonly saveModel: () => Promise<void>;
	/** The tasks file did not read in this run: the board began empty. */
	readonly tasksLost: () => boolean;
	readonly questions: Questions;
	readonly notices: Notices;
	readonly worktreeRemoved: WorkspaceClosingPorts["worktreeRemoved"];
}

const stopped = (agentId: AgentId) => `エージェント ${agentId} を止めた`;

/** `workspace`: open on its folder. */
type PlacedWorktree = TaskWorktree & {
	readonly workspace: Workspace | undefined;
};

export class FinishedWork {
	readonly #ports: FinishedWorkPorts;

	private readonly autoCloser = new AutoCloser({
		done: () => this.doneWorkspaces(),
		close: async (workspace) => {
			const model = this.#ports.model().workspace(workspace.id);
			const repository = this.polledRepository(workspace.id);
			const isWorktree =
				model !== undefined && closingDeletesWorktree(repository, model.root);
			const worktree =
				isWorktree &&
				repository?.mainWorktree !== undefined &&
				(await this.madeForTask(model, repository.mainWorktree));
			// What goes with the worktree, said in the log. One that is there and cannot
			// be read is not closed: what would go is not known.
			const discarded =
				worktree &&
				model !== undefined &&
				(await folderIsDirectory(runtimeFor(model.location), model.root))
					? (await readChanges(await this.gitFor(model, model.root))).map(
							({ path }) => path,
						)
					: [];
			const closed = await this.#ports.acts.closeWorkspace(workspace.id, {
				folder: worktree ? "remove" : "keep",
				ends: PROGRAMS_ONLY,
				by: { kind: "devhub" },
			});
			if (closed.kind !== "closed")
				return {
					problem: leftOpen(closed.questions),
				};
			if (worktree || model === undefined) return { discarded };
			this.sayKept(model, isWorktree);
			return { kept: model.root };
		},
		release: (workspace) => {
			this.#ports.releaseWorkspace(workspace.id);
		},
		reasons: (reasons) => this.#ports.orchestrator()?.board.setTidy(reasons),
		note: (line, event) =>
			this.#ports
				.orchestrator()
				?.modes.noteLine(String(event["type"]), line, event),
		after: SYSTEM_CLOCK.after,
	});

	/**
	 * A done one of the orchestrator's is the done sweep's (`autoCloser`): one
	 * closer for each Workspace (`docs/window-and-pages.md`). One prepared for a
	 * start that waits is held by that start, and is no done one either
	 * (`DoneWork`).
	 */
	private readonly unheldCloser = new UnheldCloser({
		unheld: () => {
			const done = new Set(this.doneWorkspaces().map((one) => one.id));
			const model = this.#ports.model();
			const busy = new Set<WorkspaceId>(
				model.rows
					.filter((one) => isClosing(one) || one.state.kind === "under_way")
					.map((one) => one.id),
			);
			const starting = this.#ports.orchestrator()?.doneWork.heldForStart();
			return unheldWorkspaces(this.places())
				.filter(
					({ id }) =>
						!done.has(id) &&
						!busy.has(id) &&
						!this.personsStands(id) &&
						starting?.has(id) !== true,
				)
				.map(({ id }) => ({ id, label: model.workspaceLabel(id) }));
		},
		close: async (workspace) => {
			// Nobody asked for a worktree to go.
			const closed = await this.#ports.acts.closeWorkspace(workspace.id, {
				folder: "keep",
				ends: PROGRAMS_ONLY,
				by: { kind: "devhub" },
			});
			return closed.kind === "closed"
				? {}
				: {
						problem: leftOpen(closed.questions),
					};
		},
		note: (line, failed) => {
			console.log(line);
			if (failed !== undefined)
				this.#ports.notices.sayFailure("ワークスペースを閉じる処理")(
					new Refusal(failed.message, failed.shown),
				);
		},
		after: SYSTEM_CLOCK.after,
	});

	private async gitFor(workspace: Workspace, folder: string): Promise<GitIn> {
		return gitIn(
			await this.#ports.gitCommand(runtimeFor(workspace.location)),
			folder,
		);
	}

	/** One that cannot be read throws: it is not known whose it is. */
	private async madeForTask(
		workspace: Workspace,
		mainWorktree: string,
	): Promise<boolean> {
		return (
			this.#ports.tasks().agentRanIn(workspace) &&
			(await madeForOrchestrator(
				await this.gitFor(workspace, mainWorktree),
				workspace.root,
			))
		);
	}

	/** By the done sweep, not said yet. */
	private readonly keptFolders: {
		readonly path: string;
		readonly worktree: boolean;
	}[] = [];

	/**
	 * Nothing else on screen says that the folder of a Workspace closed as done is
	 * still there.
	 */
	private sayKept({ location, root }: Workspace, worktree: boolean): void {
		this.keptFolders.push({
			path: `${whereRequested(requestedLocation(location))}${root}`,
			worktree,
		});
		if (this.keptFolders.length > 1) return;
		setTimeout(() => {
			const kept = this.keptFolders.splice(0);
			this.#ports.notices.report({
				level: "info",
				summary:
					"Orchestrator の作業が終わったワークスペースを閉じました。フォルダは残しています。",
				detail: [
					...kept.map((one) => one.path),
					...(kept.some((one) => one.worktree)
						? [
								`Orchestrator の作業のために作ったものと確かめられないワークツリーは、削除しません。${DELETE_A_KEPT_WORKTREE}`,
							]
						: []),
				].join("\n"),
			});
		}, KEPT_SAID_AFTER_MS);
	}

	constructor(ports: FinishedWorkPorts) {
		this.#ports = ports;
	}

	boardPublished(): void {
		this.autoCloser.observe();
	}

	/**
	 * After what a sweep reads moved: the projection, once it has gone out
	 * (`AppController.projectionChanged`), or what an Editor holds unsaved.
	 */
	readonly sweepWorkspacesSoon = onceSoon(() => {
		this.unheldCloser.observe();
		this.autoCloser.observe();
	});

	async finishTaskWork(
		work: Omit<
			Parameters<OrchestratorServicePorts["finishTaskWork"]>[0],
			"agentIds"
		>,
	): Promise<readonly string[]> {
		const task = this.taskAgents(work.id);
		const {
			live,
			worktrees: open,
			kept,
		} = await this.taskWorktrees(task, {
			closed: false,
		});
		const steps: string[] = [];
		const stop = async (agentId: AgentId): Promise<void> => {
			await this.#ports.acts.closeAgent(agentId);
			steps.push(stopped(agentId));
		};
		// 「タスクを削除」: the worktrees' Workspaces leave the orchestrator's side: on
		// it with no task they would be done ones, whose worktree may go
		// (`madeForTask`). Written down before the task leaves its file, so
		// that no crash leaves one there without it. One that could not be read
		// may be a worktree too, and leaves as well.
		if (work.keepWorktrees === true) {
			for (const { agent } of live) await stop(agent.id);
			const staying = [
				...open.map(({ workspace, root }) => ({
					workspace,
					said: `worktree ${root} は残した`,
				})),
				...kept
					.filter((one) => one.failure !== undefined)
					.map(({ workspace, root, reason }) => ({
						workspace,
						said: stayedWords(root, reason),
					})),
			];
			for (const { workspace, said } of staying) {
				if (
					workspace !== undefined &&
					this.#ports.model().workspace(workspace.id) !== undefined
				)
					this.#ports.releaseWorkspace(workspace.id);
				steps.push(said);
			}
			if (staying.length > 0) await this.#ports.saveModel();
			return steps;
		}
		const { going, held } = this.worktreesGoing(task, work.worktrees);
		// Nothing is stopped while a worktree holds work, and the close removes
		// it by this reading.
		const read = await checkTaskWorktrees(
			await this.worktreesToRead(going),
			work.discard === true,
		);
		const leftovers = [...read].flatMap(([root, one]) => [
			...one.left,
			// Only those the person was told of come this far.
			...(one.loose > 0
				? [{ root, reason: countedWords(LOOSE_COMMITS, one.loose) }]
				: []),
		]);
		if (leftovers.length > 0)
			steps.push(`残っていた作業を捨てる: ${leftoversText(leftovers)}`);
		// The agents in its worktrees go with them.
		const inside = new Set(going.map((one) => one.workspace?.id));
		for (const { agent, workspace } of live) {
			if (inside.has(workspace.id)) continue;
			await stop(agent.id);
		}
		for (const one of going) {
			const { workspace, root } = one;
			// Its agents as they are before the close stops them.
			const agentIds = workspace?.agents.map((each) => each.id) ?? [];
			if (workspace !== undefined) {
				const closed = await this.#ports.acts.closeWorkspace(
					workspace.id,
					{
						// One the last poll does not know for a worktree is closed
						// with its folder, which goes below.
						folder: closingDeletesWorktree(
							this.polledRepository(workspace.id),
							root,
						)
							? "remove"
							: "keep",
						ends: {
							agents: true,
							terminalProcesses: true,
							// Only what the leftovers listed is discarded: an editor
							// not saved stops the close, said.
							unsavedEditors: false,
						},
						by: { kind: "devhub" },
					},
					{ dirty: filesLeft(read.get(root)), told: looseTold(one) },
				);
				if (closed.kind !== "closed")
					throw new Refusal(
						`${root} を閉じられなかった: ${leftOpen(closed.questions).message}${steps.length === 0 ? "" : ` (済み: ${steps.join("、")})`}`,
						`${root} を閉じられませんでした。${leftOpen(closed.questions).shown}${steps.length === 0 ? "" : `（ここまでに済んだもの: ${steps.join("、")}）`}`,
					);
			}
			const removed = await this.removeTaskWorktree(one, read.get(root));
			steps.push(
				workspace !== undefined
					? `worktree ${root} を削除し、ワークスペースを閉じた${agentIds.length === 0 ? "" : `（中のエージェント ${agentIds.join(", ")} も止めた）`}`
					: removed
						? `worktree ${root} を削除した`
						: `worktree ${root} はもう無い`,
			);
		}
		// What it left is said, never passed over.
		const gone = new Set(going.map((one) => one.root));
		const stayed = new Map(
			[...kept, ...held].map(({ root, reason }) => [root, reason]),
		);
		for (const [root, reason] of stayed)
			if (!gone.has(root)) steps.push(stayedWords(root, reason));
		return steps;
	}

	private taskAgents(id: TaskId): Pick<Task, "id" | "agents"> {
		return this.#ports.tasks().task(id) ?? { id, agents: [] };
	}

	private polledRepository(id: WorkspaceId) {
		return repositoryOf(this.#ports.repositories(), id);
	}

	private placesNow(): PlacesNow {
		const model = this.#ports.model();
		return {
			tasks: this.#ports.tasks().tasks(),
			openOn: (place) => workspaceAt(model.workspaces, place),
			own: model,
		};
	}

	/**
	 * Those it removes now, and those that came to be another's since it was
	 * decided, with whose.
	 */
	private worktreesGoing(
		task: Pick<Task, "id" | "agents">,
		worktrees: readonly TaskWorktree[],
	) {
		const now = this.placesNow();
		const going: PlacedWorktree[] = [];
		const held: KeptWorktree[] = [];
		for (const one of worktrees) {
			const { workspace, stays } = placeOfTask(task, one, now);
			if (stays === undefined) going.push({ ...one, workspace });
			else held.push({ root: one.root, reason: stays });
		}
		return { going, held };
	}

	/** False: the folder was gone already. */
	private async removeTaskWorktree(
		one: TaskWorktree,
		left: WorktreeLeftovers | undefined,
	): Promise<boolean> {
		const machine = one.machine;
		const runtime = runtimeById(machine);
		if (!(await folderIsDirectory(runtime, one.root))) return false;
		await disposeWorktreeFolder(
			gitIn(await this.#ports.gitCommand(runtime), one.mainWorktree),
			one.root,
			filesLeft(left) === true,
			looseTold(one),
		);
		this.#ports.worktreeRemoved({
			machine,
			repository: one.mainWorktree,
			path: one.root,
			...(left?.branch === undefined ? {} : { branch: left.branch }),
		});
		return true;
	}

	/** Those that are there. */
	private async worktreesToRead(
		worktrees: readonly TaskWorktree[],
	): Promise<WorktreeToRead[]> {
		const checked: WorktreeToRead[] = [];
		for (const one of worktrees) {
			const { root } = one;
			const runtime = runtimeById(one.machine);
			if (await folderIsDirectory(runtime, root))
				checked.push({
					root,
					git: await this.#ports.gitCommand(runtime),
					told: looseTold(one),
				});
		}
		return checked;
	}

	async readTaskLeftovers(
		work: Omit<TaskWork, "agentIds">,
	): Promise<readonly Leftover[]> {
		const { going } = this.worktreesGoing(
			this.taskAgents(work.id),
			work.worktrees,
		);
		const read = await readTaskWorktrees(await this.worktreesToRead(going));
		return [...read.values()].flatMap((one) => one.left);
	}

	/**
	 * One that could not be read fails it: a worktree is never left behind for
	 * not having been looked at.
	 */
	async cleanupWorktrees(id: TaskId): Promise<readonly TaskWorktree[]> {
		const { worktrees, kept } = await this.taskWorktrees(this.taskAgents(id), {
			closed: false,
		});
		for (const one of kept) if (one.failure !== undefined) throw one.failure;
		return worktrees.map(({ machine, root, mainWorktree }) => ({
			machine,
			root,
			mainWorktree,
		}));
	}

	/**
	 * A task's agents as open now, and the folders they are or were in: its
	 * worktrees, which are its to remove, and those `kept`, with why (`failure`:
	 * it was not read). Those no Workspace is open on are looked at only with
	 * `closed`.
	 */
	private async taskWorktrees(
		task: Pick<Task, "id" | "agents">,
		{ closed }: { readonly closed: boolean },
	) {
		const model = this.#ports.model();
		const live = task.agents.flatMap(
			({ agentId }) => model.agentPlace(agentId) ?? [],
		);
		const worktrees: PlacedWorktree[] = [];
		const kept: (KeptWorktree & {
			readonly workspace: Workspace | undefined;
			readonly failure?: Error;
		})[] = [];
		for (const { machine, root, workspace, stays } of placesOfTask(
			task,
			live.map((one) => one.workspace),
			this.placesNow(),
		)) {
			if (workspace === undefined && !closed) continue;
			if (stays !== undefined) {
				kept.push({ root, workspace, reason: stays });
				continue;
			}
			try {
				if (
					workspace === undefined &&
					!(await folderIsDirectory(runtimeById(machine), root))
				)
					continue;
				const mainWorktree =
					workspace === undefined
						? (await readWorktreeFolder(runtimeById(machine), root))
								?.mainWorktree
						: await this.cloneOfWorktree(workspace);
				if (mainWorktree === undefined)
					kept.push({ root, workspace, reason: "worktree ではない" });
				else worktrees.push({ machine, root, mainWorktree, workspace });
			} catch (error: unknown) {
				kept.push({
					root,
					workspace,
					reason: `読めなかった: ${failureText(error)}`,
					failure: asError(error),
				});
			}
		}
		return { live, worktrees, kept };
	}

	/**
	 * The clone Workspace `workspace`'s folder is a linked worktree of: as the
	 * last poll read it, else (not polled yet, as at a launch) as the folder says
	 * itself.
	 */
	private async cloneOfWorktree(
		workspace: Workspace,
	): Promise<string | undefined> {
		const repository = this.polledRepository(workspace.id);
		return closingDeletesWorktree(repository, workspace.root)
			? repository?.mainWorktree
			: (
					await readWorktreeFolder(
						runtimeFor(workspace.location),
						workspace.root,
					)
				)?.mainWorktree;
	}

	/** Nothing is read from git here. */
	private async taskDeletionWorktrees(taskId: TaskId) {
		const task = this.#ports.tasks().requireTask(taskId);
		return { task, ...(await this.taskWorktrees(task, { closed: true })) };
	}

	async taskWorktreeRoots(taskId: TaskId): Promise<readonly string[]> {
		const { worktrees } = await this.taskDeletionWorktrees(taskId);
		return worktrees.map((one) => one.root);
	}

	/**
	 * `docs/orchestrator.md`, "Deleting a task". A failure throws, in words; the
	 * task stays with what is left to do, which the orchestrator goes on with.
	 */
	async deleteTask(taskId: TaskId, removeWorktrees: boolean): Promise<void> {
		const act = this.#ports.questions.act();
		const service = this.#ports.requireOrchestrator();
		const { task, live, worktrees, kept } =
			await this.taskDeletionWorktrees(taskId);
		if (removeWorktrees && worktrees.length === 0)
			throw new Refusal(
				`${taskTag(task)}には削除できるワークツリーがありません。`,
				`「${task.title}」には削除できるワークツリーがありません。`,
			);
		const read: WorktreeLeftovers[] = [];
		if (removeWorktrees)
			for (const { machine, root } of worktrees)
				read.push(
					await readLeftovers({
						root,
						git: await this.#ports.gitCommand(runtimeById(machine)),
					}),
				);
		const confirm = deletionConfirm({
			task,
			agents: live.map(
				({ agent }) => agentOfTask(task, agent.id)?.name ?? String(agent.id),
			),
			worktrees: removeWorktrees
				? { kind: "removed", removed: read }
				: { kind: "stay", roots: worktrees.map((one) => one.root) },
			kept,
		});
		const answer = await this.#ports.questions.pick({
			act,
			title: "タスクの削除",
			question: `${confirm.message}\n\n${confirm.detail}`,
			rows: confirm.rows,
		});
		if (answer !== "delete") return;
		const steps = await service.endings.deleteTaskByPerson(task.id, {
			keepWorktrees: !removeWorktrees,
			discard: confirm.discards,
			...(removeWorktrees
				? {
						worktrees: worktrees.map(({ machine, root, mainWorktree }, at) => {
							const told = read[at]?.loose ?? 0;
							return {
								machine,
								root,
								mainWorktree,
								...(told === 0 ? {} : { looseTold: told }),
							};
						}),
					}
				: {}),
		});
		console.log(
			`[devhub] task ${taskMark(task.number)} deleted by the person: ${steps.join("; ")}`,
		);
	}

	/**
	 * Whether something of the person's stands in a Workspace, which no closer of
	 * DevHub's own ends (`tidyReason` says which of them it is).
	 */
	private personsStands(workspaceId: WorkspaceId): boolean {
		return (
			this.#ports.unsaved(workspaceId).length > 0 ||
			this.personsPrograms(workspaceId).length > 0
		);
	}

	/** In the terminals the person opened. */
	private personsPrograms(workspaceId: WorkspaceId): readonly string[] {
		const running =
			this.#ports.model().workspace(workspaceId)?.terminals.programs ?? [];
		return running
			.filter((one) => this.#ports.openedBy(one.ptyId) === undefined)
			.map((one) => one.program);
	}

	private places() {
		const { rows, scratchWorkspaceId, orchestratorWorkspaceId } =
			this.#ports.model();
		return { workspaces: rows, scratchWorkspaceId, orchestratorWorkspaceId };
	}

	private doneWorkspaces(): readonly DoneWorkspace[] {
		const orchestrator = this.#ports.orchestrator();
		// With the tasks lost, one that nothing about is open is not known to be
		// done: it closes as one nothing holds, its folder kept.
		if (orchestrator === undefined || this.#ports.tasksLost()) return [];
		const model = this.#ports.model();
		const statusOf = (agent: Agent) =>
			drawnStatus(agent, model.childrenOf(agent.id));
		return orchestrator.doneWork
			.doneOf(
				sidebarWorkspaces(this.places()).managed.filter(
					(one) => one.state.kind !== "under_way",
				),
				statusOf,
			)
			.map((workspace) => {
				const agents = workspace.agents.filter(
					(agent) => agent.id !== model.orchestratorAgentId,
				);
				const repository = this.polledRepository(workspace.id);
				return {
					id: workspace.id,
					label: model.workspaceLabel(workspace.id),
					pinned: workspace.pinned,
					personAgents: agents.filter(
						({ id, managed }) =>
							!orchestratorsAgent({
								managed,
								direct: orchestrator.directTalk.isDirectTalk(id),
							}),
					).length,
					managedAgents: agents.filter((agent) => agent.managed).length,
					busy: agents.some(
						(agent) => agentAtTurn(statusOf(agent)) || beingClosed(agent),
					),
					unsaved: this.#ports.unsaved(workspace.id),
					programs: this.personsPrograms(workspace.id),
					...(closingDeletesWorktree(repository, workspace.root)
						? {
								worktree: {
									...(repository?.branch === undefined
										? {}
										: { branch: repository.branch }),
									...(repository?.ahead === undefined
										? {}
										: { ahead: repository.ahead }),
								},
							}
						: {}),
				};
			});
	}
}
