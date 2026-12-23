/**
 * What is stopped, closed and removed once work is over
 * (`docs/orchestrator.md`, "Completion" and "Deleting a task"): a task's
 * Agents and worktrees at its close, its drop and its deletion by the person,
 * and the Workspaces left behind — the orchestrator's done ones
 * (`autoClose.ts`) and those nothing holds open (`unheldWorkspaces.ts`).
 *
 * Which task ends, and when, is the orchestrator's
 * (`OrchestratorService`); how a Workspace closes is the controller's, the
 * same as from the window.
 */

import type { MachineId } from "../../model/machineId.js";
import { leftOpen, type AnsweredCloses } from "./answeredCloses.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import type { Notices } from "./notices.js";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard.js";
import type { RepositoryStatusWire } from "../../ipc/repositoryStatus.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { agentId as parseAgentId, type WorkspaceId } from "../../model/ids.js";
import type { Workspace } from "../../model/workspace.js";
import { agentAtTurn } from "../../model/agentStatus.js";
import { beingClosed, isClosing } from "../../model/close.js";
import { countedWords, LOOSE_COMMITS } from "../../model/closeInspection.js";
import { closingDeletesWorktree } from "../../model/worktrees.js";
import { requestedLocation, whereRequested } from "../../model/intents.js";
import { orchestratorItems } from "../../model/orchestratorLanes.js";
import { AutoCloser, type DoneWorkspace } from "../orchestrator/autoClose.js";
import { UnheldCloser, unheldWorkspaces } from "./unheldWorkspaces.js";
import type { AppModel } from "../../model/appModel.js";
import { failureText } from "../../model/failure.js";
import type { Questions } from "../questions/questions.js";
import {
	checkTaskWorktrees,
	readLeftovers,
	readTaskWorktrees,
	type WorktreeLeftovers,
	type WorktreeToRead,
} from "./taskWorktrees.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import { ranIn } from "../../model/taskAgents.js";
import type { Task, TaskWorktree } from "../../model/tasks.js";
import { runtimeById, runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { RemovedWorktreeRecord } from "../../model/removedWorktrees.js";
import { madeForOrchestrator, readChanges } from "./gitReadings.js";
import type { GitCommand } from "./git.js";
import {
	disposeWorktreeFolder,
	folderIsDirectory,
	looseTold,
	readWorktreeFolder,
} from "./worktreeFolder.js";
import { deletionConfirm } from "./taskDeletion.js";
import { Refusal } from "../../model/refusal.js";
import { THIS_MACHINE } from "../../model/machineId.js";

/** The sweep's closes of one moment are one notice: how long it waits for the rest. */
const KEPT_SAID_AFTER_MS = 2_000;

export interface FinishedWorkPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** What the pages draw, as it is when asked. */
	readonly snapshot: () => AppSnapshotWire;
	/** The board last published; none before the first. */
	readonly board: () => OrchestratorBoardWire | undefined;
	/** The repositories as the last poll read them. */
	readonly repositories: () => RepositoryStatusWire;
	readonly orchestrator: () => OrchestratorService | undefined;
	/** The same, refused in words while it is not running yet. */
	readonly requireOrchestrator: () => OrchestratorService;
	/** The tasks as they are recorded; refused in words with it. */
	readonly tasks: () => Pick<TaskStore, "task" | "tasks" | "agentRanIn">;
	/** A Workspace's files changed in its Editor and not saved, by name. */
	readonly unsaved: (workspaceId: string) => readonly string[];
	/** The Agent that opened terminal `pane`, if one did: none is the person's. */
	readonly openedBy: (pane: string) => string | undefined;
	/** The `git` of a machine. */
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
	/** The closes of an Agent and of a Workspace, with every question they would ask answered. */
	readonly acts: Pick<AnsweredCloses, "closeAgent" | "closeWorkspace">;
	/** Off the orchestrator's side. */
	readonly releaseWorkspace: (workspaceId: string) => void;
	/** The model as it is now, in the state file; refuses when it could not be written. */
	readonly saveModel: () => Promise<void>;
	/** The tasks file did not read in this run: the board began empty. */
	readonly tasksLost: () => boolean;
	readonly questions: Questions;
	readonly notices: Notices;
	/** A worktree git has forgotten now, to be kept in the state. */
	readonly worktreeRemoved: (removed: RemovedWorktreeRecord) => void;
}

export class FinishedWork {
	readonly #ports: FinishedWorkPorts;

	/**
	 * The orchestrator's done Workspaces closed when safe, else marked 要整理
	 * (`autoClose.ts`): there is no 完了 lane.
	 */
	private readonly autoCloser = new AutoCloser({
		done: () => this.doneWorkspaces(),
		close: async (workspace) => {
			const model = this.#ports
				.model()
				.workspaces.find((one) => one.id === workspace.id);
			const repository = this.#ports
				.repositories()
				.workspaces.find((entry) => entry.workspaceId === workspace.id);
			const isWorktree =
				model !== undefined && closingDeletesWorktree(repository, model.root);
			const worktree =
				isWorktree &&
				repository?.mainWorktree !== undefined &&
				(await this.madeForTask(model, repository.mainWorktree));
			// What goes with the worktree, said in the log: the agents'
			// leftovers, uncommitted and untracked. One that is there and
			// cannot be read is not closed: what would go is not known.
			const discarded =
				worktree &&
				model !== undefined &&
				(await folderIsDirectory(runtimeFor(model.location), model.root))
					? (
							await readChanges(
								await this.#ports.gitCommand(runtimeFor(model.location)),
								model.root,
							)
						).map((line) => line.slice(3))
					: [];
			const closed = await this.#ports.acts.closeWorkspace(workspace.id, {
				folder: worktree ? "remove" : "keep",
				ends: {
					agents: false,
					terminalProcesses: true,
					// The person's, whoever made the folder.
					unsavedEditors: false,
				},
				by: "devhub",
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
		setTimer: (ms, run) => {
			const timer = setTimeout(run, ms);
			return { cancel: () => clearTimeout(timer) };
		},
	});

	/**
	 * The Workspaces nothing holds open, closed (`unheldWorkspaces.ts`): no
	 * agent left in them and not among the person's rows. A done one of the
	 * orchestrator's is the done sweep's (`autoCloser`), closed its way: one
	 * closer for each Workspace. What of the person's stands in it is waited
	 * for (`personsStands`), as the done sweep does. One prepared for a start that waits is held
	 * by that start: the board says so (`startsIn`), and by it neither is it
	 * a done one (`laneOf`).
	 */
	private readonly unheldCloser = new UnheldCloser({
		unheld: () => {
			const done = new Set(this.doneWorkspaces().map((one) => one.id));
			const model = this.#ports.model();
			// One on its way, here or away, is not one left behind.
			const busy = new Set<string>(
				model.rows
					.filter((one) => isClosing(one) || one.state.kind === "under_way")
					.map((one) => one.id),
			);
			const startsIn = this.#ports.board()?.startsIn ?? {};
			return unheldWorkspaces(this.#ports.snapshot()).filter(
				(workspace) =>
					!done.has(workspace.id) &&
					!busy.has(workspace.id) &&
					!this.personsStands(workspace.id) &&
					startsIn[workspace.id] === undefined,
			);
		},
		close: async (workspace) => {
			// Its folder stays: nobody asked for a worktree to go.
			const closed = await this.#ports.acts.closeWorkspace(workspace.id, {
				folder: "keep",
				ends: {
					agents: false,
					terminalProcesses: true,
					unsavedEditors: false,
				},
				by: "devhub",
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
		setTimer: (ms, run) => {
			const timer = setTimeout(run, ms);
			return { cancel: () => clearTimeout(timer) };
		},
	});

	/**
	 * Whether worktree `workspace` was made for a task that had an agent in it:
	 * DevHub made it for the orchestrator's side (`madeForOrchestrator`), and an
	 * agent of a task ran there. One that cannot be read throws: it is not known
	 * whose it is.
	 */
	private async madeForTask(
		workspace: Workspace,
		mainWorktree: string,
	): Promise<boolean> {
		return (
			this.#ports.tasks().agentRanIn(workspace.machine, workspace.root) &&
			(await madeForOrchestrator(
				await this.#ports.gitCommand(runtimeFor(workspace.location)),
				mainWorktree,
				workspace.root,
			))
		);
	}

	/** The folders kept by the done sweep and not said yet. */
	private readonly keptFolders: {
		readonly path: string;
		readonly worktree: boolean;
	}[] = [];

	/**
	 * Done Workspace `workspace` is closed and its folder is still there: nothing
	 * else on screen says so. Those closed together are said together.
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
					"オーケストレーターの作業が終わったワークスペースを閉じました。フォルダは残しています。",
				detail: [
					...kept.map((one) => one.path),
					...(kept.some((one) => one.worktree)
						? [
								"オーケストレーターの作業のために作ったものと確かめられないワークツリーは、削除しません。不要なら、開いてから閉じると削除できます。",
							]
						: []),
				].join("\n"),
			});
		}, KEPT_SAID_AFTER_MS);
	}

	private workspaceSweepDue = false;

	constructor(ports: FinishedWorkPorts) {
		this.#ports = ports;
	}

	/** A board was published: what is done may have moved. */
	boardPublished(): void {
		this.autoCloser.observe();
	}

	/**
	 * After what a sweep reads moved: the projection, once it has gone out
	 * (`AppController.projectionChanged`), or what an Editor holds unsaved.
	 */
	sweepWorkspacesSoon(): void {
		if (this.workspaceSweepDue) return;
		this.workspaceSweepDue = true;
		setImmediate(() => {
			this.workspaceSweepDue = false;
			this.unheldCloser.observe();
			this.autoCloser.observe();
		});
	}

	/**
	 * A close or a drop's cleanup (docs/orchestrator.md "Completion"): the
	 * task's worktrees (`worktrees`, as its decision holds them:
	 * `cleanupWorktrees`) checked first: one with uncommitted or untracked
	 * files or unpushed commits refuses it all (`LeftoverWork`, saying which
	 * and what) unless `discard`, when what is left is discarded with them
	 * (said in the steps; branches and their commits stay, and commits no
	 * branch has refuse it all the same, but for those the person was told of
	 * and chose to lose: `TaskWorktree.looseTold`). Then the task's other
	 * agents stopped, then those Workspaces closed with their worktrees
	 * removed (their agents stopped with them). The steps done, in words; a
	 * step that fails throws.
	 *
	 * Run again after one that failed half way, it does what is left: an
	 * agent stopped, a Workspace closed and a folder gone are done, and a
	 * worktree whose Workspace has closed since is removed by itself.
	 */
	async finishTaskWork(work: {
		readonly id: TaskId;
		readonly worktrees: readonly TaskWorktree[];
		readonly discard?: true;
		readonly keepWorktrees?: true;
	}): Promise<readonly string[]> {
		const task = this.taskAgents(work.id);
		const { live, worktrees: open, kept } = await this.taskWorktrees(task);
		// The person's 「タスクを削除」: every agent of it stopped, its
		// worktrees neither read nor removed. Their Workspaces leave the
		// orchestrator's side, and so close by themselves as ones nothing
		// holds, the folder kept: on that side with no task they would be done
		// ones, whose worktree may go (`madeForTask`). Written down before the
		// task leaves its file, so that no crash leaves one there without it.
		// One that could not be read may be a worktree too, and leaves as well.
		if (work.keepWorktrees === true) {
			const steps: string[] = [];
			for (const { agent } of live) {
				await this.#ports.acts.closeAgent(agent.id);
				steps.push(`エージェント ${agent.id} を止めた`);
			}
			const staying = [
				...[...open].map(([id, { workspace }]) => ({
					id,
					said: `worktree ${workspace.root} は残した`,
				})),
				...[...kept]
					.filter(([, one]) => one.failure !== undefined)
					.map(([id, { root, reason }]) => ({
						id,
						said: `ワークスペース ${root} は残した（${reason}）`,
					})),
			];
			for (const { id, said } of staying) {
				if (this.#ports.model().workspace(id) !== undefined)
					this.#ports.releaseWorkspace(id);
				steps.push(said);
			}
			if (staying.length > 0) await this.#ports.saveModel();
			return steps;
		}
		const { going, held } = this.worktreesGoing(task, work.worktrees);
		// 1. Nothing is stopped while a worktree holds work, unless it is
		// discarded: each read from git now (`checkTaskWorktrees`), and the
		// close removes it by that reading.
		const read = await checkTaskWorktrees(
			await this.worktreesToRead(going),
			work.discard === true,
		);
		const leftovers = [...read].flatMap(([root, one]) => [
			...one.lines,
			// Only those the person was told of come this far.
			...(one.loose > 0
				? [`${root}: ${countedWords(LOOSE_COMMITS, one.loose)}`]
				: []),
		]);
		const steps: string[] = [];
		if (leftovers.length > 0)
			steps.push(`残っていた作業を捨てる: ${leftovers.join("; ")}`);
		// 2. Its agents elsewhere stopped (those in its worktrees go with them).
		const inside = new Set(going.map((one) => one.workspace?.id));
		for (const { agent, workspace } of live) {
			if (inside.has(workspace.id)) continue;
			await this.#ports.acts.closeAgent(agent.id);
			steps.push(`エージェント ${agent.id} を止めた`);
		}
		// 3. Its worktrees removed, their Workspaces closed.
		for (const one of going) {
			const { workspace, root } = one;
			// Its agents as they are before the close stops them.
			const agents = workspace?.agents.map((each) => each.id) ?? [];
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
						by: "devhub",
					},
					{ dirty: read.get(root)?.dirty, told: looseTold(one) },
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
					? `worktree ${root} を削除し、ワークスペースを閉じた${agents.length === 0 ? "" : `（中のエージェント ${agents.join(", ")} も止めた）`}`
					: removed
						? `worktree ${root} を削除した`
						: `worktree ${root} はもう無い`,
			);
		}
		// 4. What it left: said, never passed over.
		const gone = new Set(going.map((one) => one.root));
		for (const { root, reason } of [...kept.values(), ...held])
			if (!gone.has(root))
				steps.push(`ワークスペース ${root} は残した（${reason}）`);
		return steps;
	}

	/** Task `id`, as the orchestrator records it, with the agents it has had. */
	private taskAgents(id: TaskId): Pick<Task, "id" | "agents"> {
		return this.#ports.tasks().task(id) ?? { id, agents: [] };
	}

	/** Workspace `id`'s repository, as the last poll read it. */
	private polledRepository(id: WorkspaceId) {
		return this.#ports
			.repositories()
			.workspaces.find((entry) => entry.workspaceId === id);
	}

	/** The Workspace open on `folder` of `machine`, when one is. */
	private workspaceOnFolder(
		machine: MachineId,
		folder: string,
	): Workspace | undefined {
		return this.#ports
			.model()
			.workspaces.find((one) => one.root === folder && one.machine === machine);
	}

	/** The other open task one of whose agents ran in `folder` of `machine`. */
	private otherTaskIn(
		id: number,
		machine: MachineId,
		folder: string,
	): Task | undefined {
		return this.#ports
			.tasks()
			.tasks()
			.find(
				(one) =>
					one.id !== id &&
					one.done === undefined &&
					one.agents.some((agent) => ranIn(agent, machine, folder)),
			);
	}

	/**
	 * Of the worktrees task `task`'s cleanup is to remove, those it removes
	 * now, each with the Workspace open on it (none: it closed since), and
	 * those someone else came to use since it was decided, with who.
	 */
	private worktreesGoing(
		task: Pick<Task, "id" | "agents">,
		worktrees: readonly TaskWorktree[],
	) {
		const ours = new Set(task.agents.map((one) => one.agentId));
		const going: (TaskWorktree & {
			readonly workspace: Workspace | undefined;
		})[] = [];
		const held: { readonly root: string; readonly reason: string }[] = [];
		for (const one of worktrees) {
			const workspace = this.workspaceOnFolder(one.machine, one.root);
			const other =
				workspace === undefined
					? this.otherTaskIn(task.id, one.machine, one.root)
					: undefined;
			if (workspace?.agents.some((agent) => !ours.has(agent.id)) === true)
				held.push({ root: one.root, reason: "ほかのエージェントもいる" });
			else if (other !== undefined)
				held.push({
					root: one.root,
					reason: `ほかのタスク %${String(other.id)} でも使っている`,
				});
			else going.push({ ...one, workspace });
		}
		return { going, held };
	}

	/**
	 * Worktree `one`'s folder removed with `git worktree remove`
	 * (`disposeWorktreeFolder`), what is left in it (`left`, as read before)
	 * with it. False: the folder was gone already.
	 */
	private async removeTaskWorktree(
		one: TaskWorktree,
		left: WorktreeLeftovers | undefined,
	): Promise<boolean> {
		const machine = one.machine;
		const runtime = runtimeById(machine);
		if (!(await folderIsDirectory(runtime, one.root))) return false;
		await disposeWorktreeFolder(
			await this.#ports.gitCommand(runtime),
			one.mainWorktree,
			one.root,
			left?.dirty === true,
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

	/** Those of worktrees `worktrees` that are there, each with the git that reads it. */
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

	/**
	 * What is left in the worktrees a task's cleanup would remove
	 * (`finishTaskWork`'s), read from git now, nothing done: how a cleanup
	 * held at leftovers is read again (the orchestrator's `readLeftovers`).
	 */
	async readTaskLeftovers(work: {
		readonly id: TaskId;
		readonly worktrees: readonly TaskWorktree[];
	}): Promise<readonly string[]> {
		const { going } = this.worktreesGoing(
			this.taskAgents(work.id),
			work.worktrees,
		);
		const read = await readTaskWorktrees(await this.worktreesToRead(going));
		return [...read.values()].flatMap((one) => one.lines);
	}

	/**
	 * The worktrees task `id`'s cleanup removes, as they stand open now
	 * (`taskWorktrees`): what its decision keeps before anything is stopped
	 * (the orchestrator's `taskWorktrees`). One that could not be read fails
	 * it: a worktree is never left behind for not having been looked at.
	 */
	async cleanupWorktrees(id: TaskId): Promise<readonly TaskWorktree[]> {
		const { worktrees, kept } = await this.taskWorktrees(this.taskAgents(id));
		for (const one of kept.values())
			if (one.failure !== undefined) throw one.failure;
		return [...worktrees.values()].map(({ workspace, mainWorktree }) => ({
			machine: workspace.machine,
			root: workspace.root,
			mainWorktree,
		}));
	}

	/**
	 * A task's agents as open now, and its worktrees: the managed
	 * Workspaces that are a worktree and hold only the task's agents, never
	 * the person's own folders — those its agents are in, and those they ran
	 * in and have left, unless the person opened it or another open task's
	 * agent ran there. `failure`: one kept for not having been read.
	 */
	private async taskWorktrees(task: Pick<Task, "id" | "agents">) {
		const model = this.#ports.model();
		const ours = new Set(task.agents.map((one) => one.agentId));
		const live = task.agents.flatMap(({ agentId }) => {
			const agent = model.agent(parseAgentId(agentId));
			const workspace =
				agent === undefined ? undefined : model.workspaceForAgent(agent.id);
			return agent === undefined || workspace === undefined
				? []
				: [{ agent, workspace }];
		});
		const places = new Map(
			live.map(({ workspace }) => [workspace.id, workspace]),
		);
		for (const { folder, machine = THIS_MACHINE } of task.agents) {
			if (folder === undefined) continue;
			const workspace = this.workspaceOnFolder(machine, folder);
			if (
				workspace?.managed === true &&
				!workspace.pinned &&
				workspace.agents.every((one) => ours.has(one.id)) &&
				this.otherTaskIn(task.id, machine, folder) === undefined
			)
				places.set(workspace.id, workspace);
		}
		const worktrees = new Map<
			WorkspaceId,
			{ readonly workspace: Workspace; readonly mainWorktree: string }
		>();
		// The Workspaces its agents are in that are not removed, and why: said
		// in the cleanup's steps.
		const kept = new Map<
			WorkspaceId,
			{
				readonly root: string;
				readonly reason: string;
				readonly failure?: Error;
			}
		>();
		for (const workspace of places.values()) {
			const { root } = workspace;
			const why = !workspace.managed
				? "マスターのワークスペース"
				: workspace.id === model.scratchWorkspaceId ||
					  workspace.id === model.orchestratorWorkspaceId
					? "DevHub のワークスペース"
					: !workspace.agents.every((one) => ours.has(one.id))
						? "ほかのエージェントもいる"
						: undefined;
			if (why !== undefined) {
				kept.set(workspace.id, { root, reason: why });
				continue;
			}
			try {
				const mainWorktree = await this.cloneOfWorktree(workspace);
				if (mainWorktree === undefined)
					kept.set(workspace.id, { root, reason: "worktree ではない" });
				else worktrees.set(workspace.id, { workspace, mainWorktree });
			} catch (error: unknown) {
				kept.set(workspace.id, {
					root,
					reason: `読めなかった: ${failureText(error)}`,
					failure: error instanceof Error ? error : new Error(String(error)),
				});
			}
		}
		return { live, worktrees, kept };
	}

	/**
	 * The clone Workspace `workspace`'s folder is a linked worktree of: as
	 * the last poll read it, else (not polled yet, as at a launch) as the
	 * folder says itself. Undefined: it is no worktree.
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

	/**
	 * A task's worktrees, as its deletion reads them (`taskDeletion.ts`):
	 * those its cleanup removes (`taskWorktrees`: managed Workspaces open
	 * now that are a worktree and hold only its agents), and the folders
	 * its agents ran in whose Workspace has closed since (a stopped member's,
	 * closed by the unheld sweep with the folder kept) — each only when the
	 * folder says itself it is a linked worktree (`readWorktreeFolder`), no
	 * Workspace is open on it, and no other open task's agent ran there.
	 * Nothing is read from git here. Folders not removed, with why.
	 */
	private async taskDeletionWorktrees(taskId: TaskId): Promise<{
		readonly task: Task;
		readonly live: Awaited<ReturnType<FinishedWork["taskWorktrees"]>>["live"];
		readonly worktrees: readonly (TaskWorktree & {
			readonly runtime: Runtime;
		})[];
		readonly kept: readonly {
			readonly root: string;
			readonly reason: string;
		}[];
	}> {
		const task = this.#ports.tasks().task(taskId);
		if (task === undefined || task.done !== undefined)
			throw new Refusal(
				`タスク %${String(taskId)} はありません（もう削除されたか、完了しています）。`,
				"このタスクはありません。もう削除されたか、完了しています。",
			);
		const { live, worktrees: open, kept } = await this.taskWorktrees(task);
		const model = this.#ports.model();
		const worktrees: (TaskWorktree & { readonly runtime: Runtime })[] = [
			...open.values(),
		].map(({ workspace, mainWorktree }) => ({
			machine: workspace.machine,
			root: workspace.root,
			mainWorktree,
			runtime: runtimeFor(workspace.location),
		}));
		const keptOut = [...kept.values()];
		const seen = new Set<string>(
			[
				...[...open.values()].map((one) => one.workspace),
				...[...kept.keys()].flatMap((id) => {
					const one = model.workspaces.find((w) => w.id === id);
					return one === undefined ? [] : [one];
				}),
			].map((workspace) => `${workspace.machine} ${workspace.root}`),
		);
		for (const agent of task.agents) {
			const folder = agent.folder;
			if (folder === undefined) continue;
			const machine = agent.machine ?? THIS_MACHINE;
			const key = `${machine} ${folder}`;
			if (seen.has(key)) continue;
			seen.add(key);
			if (this.workspaceOnFolder(machine, folder) !== undefined) {
				keptOut.push({ root: folder, reason: "ワークスペースが開いている" });
				continue;
			}
			const other = this.otherTaskIn(task.id, machine, folder);
			if (other !== undefined) {
				keptOut.push({
					root: folder,
					reason: `ほかのタスク %${String(other.id)} でも使っている`,
				});
				continue;
			}
			let runtime: Runtime;
			try {
				runtime = runtimeById(machine);
				if (!(await folderIsDirectory(runtime, folder))) continue;
				const read = await readWorktreeFolder(runtime, folder);
				if (read === undefined) {
					keptOut.push({ root: folder, reason: "worktree ではない" });
					continue;
				}
				worktrees.push({
					machine,
					root: folder,
					mainWorktree: read.mainWorktree,
					runtime,
				});
			} catch (error: unknown) {
				keptOut.push({
					root: folder,
					reason: `読めなかった: ${failureText(error)}`,
				});
			}
		}
		return { task, live, worktrees, kept: keptOut };
	}

	/**
	 * The worktrees the board's right-click offers to delete with the task
	 * (「タスクとワークツリーを削除」 is offered only when there is one):
	 * their roots, open or closed (`taskDeletionWorktrees`).
	 */
	async taskWorktreeRoots(taskId: TaskId): Promise<readonly string[]> {
		const { worktrees } = await this.taskDeletionWorktrees(taskId);
		return worktrees.map((one) => one.root);
	}

	/**
	 * The person's 「タスクを削除」 / 「タスクとワークツリーを削除」
	 * (docs/orchestrator.md, "Deleting a task"): what goes asked first, in
	 * words (`deletionConfirm`), each worktree read from git now; work left
	 * in one to be removed, commits no branch has among it, refuses the plain
	 * deletion, and only the forced choice discards it. Then the task dropped
	 * through the orchestrator's one cleanup (`deleteTaskByPerson`: its agents
	 * stopped, its worktrees, open or closed, removed or kept; each read again
	 * first, and kept with more such commits than were said here).
	 * Branches are never deleted. A failure throws, in words; the task stays
	 * with what is left to do, which the orchestrator goes on with.
	 */
	async deleteTask(taskId: TaskId, removeWorktrees: boolean): Promise<void> {
		const act = this.#ports.questions.act();
		const service = this.#ports.requireOrchestrator();
		const { task, live, worktrees, kept } =
			await this.taskDeletionWorktrees(taskId);
		if (removeWorktrees && worktrees.length === 0)
			throw new Refusal(
				`%${String(taskId)}「${task.title}」には削除できるワークツリーがありません。`,
				`「${task.title}」には削除できるワークツリーがありません。`,
			);
		/** Each of `worktrees`, in its place, where they go too. */
		const read: WorktreeLeftovers[] = [];
		if (removeWorktrees)
			for (const { root, runtime } of worktrees)
				read.push(
					await readLeftovers({
						root,
						git: await this.#ports.gitCommand(runtime),
					}),
				);
		const confirm = deletionConfirm({
			task: { id: task.id, title: task.title },
			agents: live.map(
				({ agent }) =>
					task.agents.find((one) => one.agentId === String(agent.id))?.name ??
					String(agent.id),
			),
			worktrees: removeWorktrees
				? { removed: read }
				: { stay: worktrees.map((one) => one.root) },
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
			`[devhub] task %${String(task.id)} deleted by the person: ${steps.join("; ")}`,
		);
	}

	/**
	 * Whether a close would end something of the person's in a Workspace: text
	 * not saved in its Editor, or a program in a terminal they opened. No
	 * closer of DevHub's own does (`tidyReason` says which of them it is).
	 */
	private personsStands(workspaceId: string): boolean {
		return (
			this.#ports.unsaved(workspaceId).length > 0 ||
			this.personsPrograms(workspaceId).length > 0
		);
	}

	/** The programs running in the terminals the person opened in a Workspace. */
	private personsPrograms(workspaceId: string): readonly string[] {
		const running =
			this.#ports.model().workspaces.find((one) => one.id === workspaceId)
				?.terminals.programs ?? [];
		return running
			.filter((one) => this.#ports.openedBy(one.terminal) === undefined)
			.map((one) => one.program);
	}

	/** The managed Workspaces nothing about is open (`laneOf`'s `closed`). */
	private doneWorkspaces(): readonly DoneWorkspace[] {
		const board = this.#ports.board();
		// With the tasks lost, one that nothing about is open is not known to
		// be done: it closes as one nothing holds, its folder kept.
		if (board === undefined || this.#ports.tasksLost()) return [];
		const snapshot = this.#ports.snapshot();
		return orchestratorItems(snapshot, board).flatMap((item) => {
			if (item.kind !== "workspace" || item.lane !== "closed") return [];
			const workspace = item.workspace;
			if (
				workspace.id === snapshot.scratchWorkspaceId ||
				workspace.state.kind === "under_way"
			)
				return [];
			const agents = workspace.agents.filter(
				(agent) => agent.id !== snapshot.orchestratorAgentId,
			);
			const managed = agents.filter((agent) => agent.managed === true);
			const repository = this.#ports
				.repositories()
				.workspaces.find((entry) => entry.workspaceId === workspace.id);
			return [
				{
					id: workspace.id,
					label: workspace.label,
					pinned: workspace.pinned === true,
					personAgents: agents.length - managed.length,
					managedAgents: managed.length,
					busy: agents.some(
						(agent) => agentAtTurn(agent.drawn.status) || beingClosed(agent),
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
				},
			];
		});
	}
}
