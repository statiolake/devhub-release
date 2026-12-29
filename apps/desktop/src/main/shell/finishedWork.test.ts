/**
 * What is stopped, closed and removed once work is over (`finishedWork.ts`):
 * a task's worktrees at its clean-up, against a real repository, and which
 * sweep closes a Workspace left behind. How each part decides is its own test's (`taskDeletion`,
 * `autoClose`, `unheldWorkspaces`).
 */

import { DELETE_A_KEPT_WORKTREE } from "../../model/worktrees.js";
import { hushed } from "../../model/console.testKit.js";
import { command as git } from "./gitRepository.testKit.js";
import { aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import type { RemovedWorktreeRecord } from "../../model/removedWorktrees.js";
import { taskId, type TaskId } from "../../model/orchestrationIds.js";
import { DoneWork } from "../orchestrator/doneWork.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codex, addRunningAgent } from "../../model/agents.testKit.js";
import { agentId, workspaceId, type WorkspaceId } from "../../model/ids.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { type OrchestratorService } from "../orchestrator/orchestratorService.js";
import { LeftoverWork } from "../orchestrator/taskEndings.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { FinishedWork, type FinishedWorkPorts } from "./finishedWork.js";
import {
	ORCHESTRATOR_LOCK_REASON,
	WORKTREE_LOCK_REASON,
} from "./gitReadings.js";
import { runGit } from "./git.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import {
	type MachineFolder,
	isThisMachine,
	THIS_MACHINE,
} from "../../model/machineId.js";

const PERSONS = workspaceId("550e8400-e29b-41d4-a716-4466554400b1");
const TREE = workspaceId("550e8400-e29b-41d4-a716-4466554400b2");
/** The task's two Agents: one in its worktree, one in the person's folder. */
const INSIDE = agentId("550e8400-e29b-41d4-a716-4466554400c1");
const OUTSIDE = agentId("550e8400-e29b-41d4-a716-4466554400c2");
const STRANGER = agentId("550e8400-e29b-41d4-a716-4466554400c3");
const TASK = { id: taskId(12), title: "ログイン修正" };

/** The person's folder, and the worktree the orchestrator made of it. */
let repository = "";
let worktree = "";
beforeEach(async () => {
	const parent = makeTempDir("devhub-finished-work-");
	repository = join(parent, "app");
	worktree = join(parent, "app_12");
	mkdirSync(repository);
	for (const args of [
		["init", "--quiet", "--initial-branch", "main"],
		["commit", "--quiet", "--allow-empty", "--message", "first"],
		["worktree", "add", "--quiet", "-b", "feature/12", worktree],
		["worktree", "lock", "--reason", ORCHESTRATOR_LOCK_REASON, worktree],
	])
		await runGit(git, args, { cwd: repository });
});

function world(
	options: {
		/** False: no Agent is open. */
		readonly agents?: boolean;
		/** True: the worktree's Workspace has closed. */
		readonly closed?: boolean;
		/** False: the invariant has not been read yet, so nothing is known to be done. */
		readonly read?: boolean;
		/** The Workspaces a start that waits is prepared in. */
		readonly startsIn?: () => ReadonlyMap<WorkspaceId, TaskId>;
		/** The row the person picks. */
		readonly picks?: string;
		/** True: the tasks file did not read in this run. */
		readonly tasksLost?: boolean;
		/** False: no Agent of a task ever ran in the worktree. */
		readonly ranThere?: boolean;
		/** What the worktree's Editor holds unsaved. */
		readonly unsaved?: () => readonly string[];
		/** The folder each of the task's Agents ran in, as recorded. */
		readonly ranIn?: string;
		/** Another open task's Agent ran in the worktree. */
		readonly otherTask?: () => boolean;
		/** The Agent that opened each terminal, by the terminal's id. */
		readonly openers?: Readonly<Record<string, string>>;
		/** The Agent the person is in direct talk with. */
		readonly talksWith?: () => string | undefined;
	} = {},
) {
	const did: string[] = [];
	const said: BoardNotice[] = [];
	const removedWorktrees: RemovedWorktreeRecord[] = [];
	const model = scratchModel();
	model.addWorkspace(localWorkspace(repository, PERSONS));
	const tree = localWorkspace(worktree, TREE);
	tree.setPinned(false);
	tree.setManaged(true);
	if (options.closed !== true) model.addWorkspace(tree);
	if (options.agents !== false && options.closed !== true) {
		addRunningAgent(model, TREE, INSIDE, codex);
		model.setAgentManaged(INSIDE, true);
		addRunningAgent(model, PERSONS, OUTSIDE, codex);
	}
	const task = {
		...TASK,
		agents: [INSIDE, OUTSIDE].map((id) => ({
			agentId: String(id),
			...(options.ranIn === undefined ? {} : { folder: options.ranIn }),
		})),
	};
	const other = {
		id: taskId(13),
		agents: [{ agentId: String(STRANGER), folder: worktree }],
	};
	const directTalk = {
		isDirectTalk: (id: string) => id === options.talksWith?.(),
	};
	const service = fakeOf<OrchestratorService>("OrchestratorService", {
		directTalk,
		endings: {
			deleteTaskByPerson: (id: number, how: object) => {
				did.push(`delete %${String(id)} ${JSON.stringify(how)}`);
				return Promise.resolve([]);
			},
		},
		board: { setTidy: () => undefined },
		doneWork: new DoneWork({
			store: { tasks: () => [] },
			members: { agentsOf: () => [], taskOf: () => undefined },
			runs: { startsIn: () => options.startsIn?.() ?? new Map() },
			invariant: { agent: () => undefined, read: options.read !== false },
			directTalk,
			board: { adoptionFailure: () => undefined },
			leader: () => undefined,
		}),
		modes: { noteLine: (type: string) => did.push(type) },
	});
	const { questions, drawn } = questionsFor((question) =>
		Promise.resolve(
			question.rows.findIndex((row) => row.label === options.picks),
		),
	);
	const work = new FinishedWork({
		model: () => model,
		repositories: () => ({
			workspaces: [
				{
					workspaceId: aWorkspaceId(String(PERSONS)),
					mainWorktree: repository,
					worktree: repository,
				},
				{
					workspaceId: aWorkspaceId(String(TREE)),
					mainWorktree: repository,
					worktree: worktree,
					branch: "feature/12",
				},
			],
		}),
		orchestrator: () => service,
		requireOrchestrator: () => service,
		tasks: () =>
			fakeOf<ReturnType<FinishedWorkPorts["tasks"]>>("TaskStore", {
				task: (id: number) => (id === TASK.id ? task : undefined),
				requireTask: (id: number) => {
					if (id !== TASK.id) throw new Error(`no %${String(id)}`);
					return task;
				},
				tasks: () => (options.otherTask?.() === true ? [task, other] : [task]),
				agentRanIn: ({ machine, root }: MachineFolder) =>
					options.ranThere !== false &&
					isThisMachine(machine) &&
					root === worktree,
			}),
		unsaved: (id) => (id === String(TREE) ? (options.unsaved?.() ?? []) : []),
		openedBy: (pane) => options.openers?.[pane],
		gitCommand: () => Promise.resolve(git),
		acts: {
			closeAgent: (id) => {
				did.push(`stop_agent ${id}`);
				return Promise.resolve({ busy: false, retried: false });
			},
			closeWorkspace: (id, answers, tree) => {
				if (answers.ends.unsavedEditors) did.push("discard unsaved");
				did.push(
					`close ${id} worktree=${answers.folder ?? "unsaid"}${tree?.told.kind === "busy" ? ` told=${String(tree.told.count)}` : ""}`,
				);
				return Promise.resolve({
					kind: "closed",
					worktree: "none",
					busyTerminalProcesses: 0,
					discarded: [],
				});
			},
		},
		releaseWorkspace: (id) => {
			did.push(`release ${id}`);
			model.setWorkspaceManaged(id, false);
		},
		saveModel: () => {
			did.push("save model");
			return Promise.resolve();
		},
		tasksLost: () => options.tasksLost === true,
		questions,
		notices: noticesInto(said),
		worktreeRemoved: (removed) => {
			removedWorktrees.push(removed);
			did.push("save");
		},
	});
	return { did, drawn, model, said, removedWorktrees, work };
}

/** A commit no branch has, in the worktree. */
const leaveLooseCommit = async () => {
	for (const args of [
		["switch", "--quiet", "--detach"],
		["commit", "--quiet", "--allow-empty", "--message", "loose"],
	])
		await runGit(git, args, { cwd: worktree });
};

/** Work not committed, in the worktree. */
const leaveWork = () => {
	writeFileSync(join(worktree, "notes.md"), "");
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("a task's clean-up", () => {
	it("removes its own worktree, stops its Agent elsewhere and leaves the person's folder, said", async () => {
		const { did, removedWorktrees, work } = world();
		const worktrees = await work.cleanupWorktrees(TASK.id);
		expect(worktrees).toEqual([
			{ machine: THIS_MACHINE, root: worktree, mainWorktree: repository },
		]);
		const steps = await work.finishTaskWork({ id: TASK.id, worktrees });
		expect(did).toEqual([
			`stop_agent ${OUTSIDE}`,
			`close ${TREE} worktree=remove`,
			"save",
		]);
		expect(existsSync(worktree)).toBe(false);
		expect(JSON.stringify(removedWorktrees)).toContain(worktree);
		expect(steps.at(-1)).toContain(repository);
		expect(steps.at(-1)).toContain("マスターのワークスペース");
	});

	it("does nothing while the worktree holds work, and says what", async () => {
		const { did, work } = world();
		leaveWork();
		const worktrees = await work.cleanupWorktrees(TASK.id);
		const refused = await work
			.finishTaskWork({ id: TASK.id, worktrees })
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(LeftoverWork);
		expect((refused as LeftoverWork).leftovers).toEqual([
			{ root: worktree, reason: "?? notes.md" },
		]);
		expect(await work.readTaskLeftovers({ id: TASK.id, worktrees })).toEqual([
			{ root: worktree, reason: "?? notes.md" },
		]);
		expect(did).toEqual([]);
	});

	it("discards that work only when told to, and says so first", async () => {
		const { work } = world();
		leaveWork();
		const steps = await work.finishTaskWork({
			id: TASK.id,
			worktrees: await work.cleanupWorktrees(TASK.id),
			discard: true,
		});
		expect(steps[0]).toContain("notes.md");
		expect(existsSync(worktree)).toBe(false);
	});

	it("refuses to discard commits no branch has, before anything is stopped", async () => {
		const { did, work } = world();
		leaveWork();
		await leaveLooseCommit();
		const worktrees = await work.cleanupWorktrees(TASK.id);
		const refused = await work
			.finishTaskWork({ id: TASK.id, worktrees, discard: true })
			.catch((error: unknown) => error);
		// Only what the word to discard does not cover.
		expect((refused as LeftoverWork).leftovers).toEqual([
			{
				root: worktree,
				reason: expect.stringContaining(`git -C ${worktree} branch`),
			},
		]);
		expect(did).toEqual([]);
		expect(existsSync(join(worktree, "notes.md"))).toBe(true);
		// Read again as all that is left.
		expect(
			await work.readTaskLeftovers({ id: TASK.id, worktrees }),
		).toHaveLength(2);
	});

	it("discards those the person was told of, said, and none where more have come since", async () => {
		await leaveLooseCommit();
		const { did, work } = world();
		const told = (looseTold: number) => ({
			id: TASK.id,
			worktrees: [
				{
					machine: THIS_MACHINE,
					root: worktree,
					mainWorktree: repository,
					looseTold,
				},
			],
			discard: true as const,
		});
		await leaveLooseCommit();
		const refused = await work
			.finishTaskWork(told(1))
			.catch((error: unknown) => error);
		expect((refused as LeftoverWork).leftovers).toEqual([
			{
				root: worktree,
				reason: expect.stringContaining("どのブランチにもないコミット 2 件"),
			},
		]);
		expect(did).toEqual([]);

		expect(await work.readTaskLeftovers(told(2))).toEqual([]);
		const steps = await work.finishTaskWork(told(2));
		expect(steps[0]).toBe(
			`残っていた作業を捨てる: ${worktree}: どのブランチにもないコミット 2 件`,
		);
		expect(did).toEqual([
			`stop_agent ${OUTSIDE}`,
			`close ${TREE} worktree=remove told=2`,
			"save",
		]);
		expect(existsSync(worktree)).toBe(false);
	});

	it("keeps a worktree another's Agent came to since it was decided", async () => {
		const { did, model, work } = world();
		const worktrees = await work.cleanupWorktrees(TASK.id);
		addRunningAgent(model, TREE, STRANGER, codex);
		const steps = await work.finishTaskWork({ id: TASK.id, worktrees });
		expect(did).toEqual([`stop_agent ${INSIDE}`, `stop_agent ${OUTSIDE}`]);
		expect(existsSync(worktree)).toBe(true);
		expect(steps.join("\n")).toContain("ほかのエージェントもいる");
	});

	/**
	 * Whose it came to be, decided before it was so and decided after: a
	 * cleanup never removes it.
	 */
	it("keeps a worktree that is another task's or the person's too, whenever that came to be so", async () => {
		for (const [becomes, why] of [
			["other", "ほかのタスク %13 でも使っている"],
			["pinned", "人のサイドバーにある"],
			["persons", "マスターのワークスペース"],
		] as const) {
			const at = { theirs: false };
			const { did, model, work } = world({
				ranIn: worktree,
				otherTask: () => at.theirs && becomes === "other",
			});
			const decided = await work.cleanupWorktrees(TASK.id);
			expect(decided).toHaveLength(1);
			at.theirs = true;
			if (becomes === "pinned") model.workspace(TREE)?.setPinned(true);
			if (becomes === "persons") model.setWorkspaceManaged(TREE, false);
			expect(await work.cleanupWorktrees(TASK.id), why).toEqual([]);
			expect(await work.taskWorktreeRoots(TASK.id), why).toEqual([]);
			const steps = await work.finishTaskWork({
				id: TASK.id,
				worktrees: decided,
			});
			expect(did, why).toEqual([
				`stop_agent ${INSIDE}`,
				`stop_agent ${OUTSIDE}`,
			]);
			expect(steps.filter((one) => one.includes(why))).toHaveLength(
				becomes === "persons" ? 2 : 1,
			);
			expect(existsSync(worktree)).toBe(true);
		}
	});

	it("run again after its Workspace closed, removes the folder by itself, once", async () => {
		const { did, work } = world({ closed: true });
		const again = {
			id: TASK.id,
			worktrees: [
				{ machine: THIS_MACHINE, root: worktree, mainWorktree: repository },
			],
		};
		expect(await work.finishTaskWork(again)).toEqual([
			`worktree ${worktree} を削除した`,
		]);
		expect(await work.finishTaskWork(again)).toEqual([
			`worktree ${worktree} はもう無い`,
		]);
		expect(did).toEqual(["save"]);
	});

	it("only stops the Agents when the worktrees are to be kept, and takes them off the orchestrator's side", async () => {
		const { did, model, work } = world();
		leaveWork();
		const steps = await work.finishTaskWork({
			id: TASK.id,
			worktrees: [],
			keepWorktrees: true,
		});
		// Written down before the task goes: managed with no task it would be
		// a done one, whose worktree the sweep may remove.
		expect(did).toEqual([
			`stop_agent ${INSIDE}`,
			`stop_agent ${OUTSIDE}`,
			`release ${TREE}`,
			"save model",
		]);
		expect(model.workspace(TREE)?.managed).toBe(false);
		expect(existsSync(worktree)).toBe(true);
		expect(steps.at(-1)).toContain(worktree);
	});
});

describe("a task the person deletes", () => {
	it("offers one whose Workspace closed, unless another task's Agent ran there", async () => {
		const at = { theirs: false };
		const { work } = world({
			closed: true,
			ranIn: worktree,
			otherTask: () => at.theirs,
		});
		expect(await work.taskWorktreeRoots(TASK.id)).toEqual([worktree]);
		expect(await work.cleanupWorktrees(TASK.id)).toEqual([]);
		at.theirs = true;
		expect(await work.taskWorktreeRoots(TASK.id)).toEqual([]);
	});

	it("offers the worktrees its clean-up would remove", async () => {
		const { work } = world();
		expect(await work.taskWorktreeRoots(TASK.id)).toEqual([worktree]);
		await expect(work.taskWorktreeRoots(taskId(99))).rejects.toThrow("%99");
	});

	it("goes on only from the answer to what would go", async () => {
		const left = world({ picks: "キャンセル" });
		await left.work.deleteTask(TASK.id, true);
		expect(left.drawn).toHaveLength(1);
		expect(left.did).toEqual([]);

		hushed("log");
		const deleted = world({ picks: "削除" });
		await deleted.work.deleteTask(TASK.id, true);
		const tree = {
			machine: THIS_MACHINE,
			root: worktree,
			mainWorktree: repository,
		};
		expect(deleted.did).toEqual([
			`delete %${String(TASK.id)} ${JSON.stringify({ keepWorktrees: false, discard: false, worktrees: [tree] })}`,
		]);

		// Commits no branch has are asked about, and the answer goes with how
		// many there were.
		await leaveLooseCommit();
		const forced = world({ picks: "変更を破棄して削除" });
		await forced.work.deleteTask(TASK.id, true);
		expect(JSON.stringify(forced.drawn)).toContain(
			"どのブランチにもないコミットが 1 件あります",
		);
		expect(forced.did).toEqual([
			`delete %${String(TASK.id)} ${JSON.stringify({ keepWorktrees: false, discard: true, worktrees: [{ ...tree, looseTold: 1 }] })}`,
		]);
	});
});

describe("a Workspace left behind", () => {
	beforeEach(() => {
		vi.useFakeTimers({
			toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"],
		});
		hushed("log");
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	const closes = (did: readonly string[]) =>
		did.filter((one) => one.startsWith("close "));
	/** Closed as done: what goes with the worktree is read from git first. */
	const closedOnce = (did: readonly string[]) =>
		vi.waitFor(
			() => {
				expect(closes(did)).toEqual([`close ${TREE} worktree=remove`]);
			},
			{ timeout: 10_000 },
		);

	it("that is the orchestrator's done one is closed once, its worktree removed", async () => {
		const { did, work } = world({ agents: false });
		work.boardPublished();
		work.sweepWorkspacesSoon();
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		await closedOnce(did);
	});

	it("that is done is not closed with text typed in its Editor, and is once that is saved", async () => {
		const at: { unsaved: readonly string[] } = { unsaved: ["notes.md"] };
		const { did, work } = world({
			agents: false,
			unsaved: () => at.unsaved,
		});
		work.boardPublished();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
		at.unsaved = [];
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		await closedOnce(did);
		expect(did).not.toContain("discard unsaved");
	});

	it("that is done is not closed while a program runs in the person's terminal, and is at its prompt or with an Agent's running", async () => {
		const { did, work, model } = world({
			agents: false,
			openers: { theirs: "agent-1" },
		});
		const sees = (program?: string) => {
			model.observeTerminalActivity([
				{
					workspaceId: aWorkspaceId(String(TREE)),
					panes: [
						{
							id: aPageId("mine"),
							running: false,
							...(program === undefined ? {} : { program }),
						},
						{ id: aPageId("theirs"), running: true, program: "node" },
					],
				},
			]);
			work.sweepWorkspacesSoon();
		};
		sees("vim");
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
		sees();
		await vi.advanceTimersByTimeAsync(61_000);
		await closedOnce(did);
	});

	/** Closed as done with its folder kept, and that said. */
	const keptOnce = async ({ did, said }: ReturnType<typeof world>) => {
		await vi.waitFor(
			() => {
				expect(closes(did)).toEqual([`close ${TREE} worktree=keep`]);
			},
			{ timeout: 10_000 },
		);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(said).toHaveLength(1);
		expect(said[0]!.summary).toContain("フォルダは残しています");
		expect(said[0]!.detail).toContain(`${worktree}\n`);
		expect(said[0]!.detail).toContain(DELETE_A_KEPT_WORKTREE);
	};

	it("that is done and was made by the person, or before that was written down, keeps its folder, said", async () => {
		for (const args of [
			["worktree", "unlock", worktree],
			["worktree", "lock", "--reason", WORKTREE_LOCK_REASON, worktree],
		])
			await runGit(git, args, { cwd: repository });
		const made = world({ agents: false });
		made.work.boardPublished();
		made.work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		await keptOnce(made);
	});

	it("that is done and had no Agent of a task in it keeps its folder, said", async () => {
		const made = world({
			agents: false,
			ranThere: false,
		});
		made.work.boardPublished();
		made.work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		await keptOnce(made);
	});

	it("whose task may have been lost with the tasks file keeps its folder", async () => {
		const { did, work } = world({
			agents: false,
			tasksLost: true,
		});
		work.boardPublished();
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([`close ${TREE} worktree=keep`]);
	});

	it("before it is known what is done is closed as one nothing holds, its folder kept", async () => {
		const { did, work } = world({ agents: false, read: false });
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([`close ${TREE} worktree=keep`]);
	});

	it("that nothing holds waits for the person's program and text not saved, and closes once they are gone", async () => {
		const at: { unsaved: readonly string[] } = { unsaved: [] };
		const { did, work, model } = world({
			agents: false,
			read: false,
			unsaved: () => at.unsaved,
		});
		const sees = (more: { readonly program?: string }) => {
			model.observeTerminalActivity([
				{
					workspaceId: aWorkspaceId(String(TREE)),
					panes: [{ id: aPageId("mine"), running: false, ...more }],
				},
			]);
			work.sweepWorkspacesSoon();
		};
		sees({ program: "vim" });
		await vi.advanceTimersByTimeAsync(61_000);
		at.unsaved = ["notes.md"];
		sees({});
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
		at.unsaved = [];
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([`close ${TREE} worktree=keep`]);
	});

	it("is not one prepared for a start that waits, until that start is given up", async () => {
		const at = { startsIn: new Map([[TREE, TASK.id]]) };
		const { did, work } = world({
			agents: false,
			startsIn: () => at.startsIn,
		});
		work.boardPublished();
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
		at.startsIn = new Map();
		work.boardPublished();
		await vi.advanceTimersByTimeAsync(61_000);
		await closedOnce(did);
	});

	it("is not one that is still being opened", async () => {
		const { did, model, work } = world({ agents: false, read: false });
		model.workspace(TREE)?.openingAt();
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
	});

	it("with an Agent at rest in it is held while it is not known what is done", async () => {
		const { did, model, work } = world({ read: false });
		model.setAgentStatus(INSIDE, "idle");
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
	});

	it("that is done is not closed with an Agent the person is in direct talk with, and is once that ends", async () => {
		const at: { talksWith: string | undefined } = { talksWith: INSIDE };
		const { did, model, work } = world({ talksWith: () => at.talksWith });
		model.setAgentStatus(INSIDE, "idle");
		work.boardPublished();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
		at.talksWith = undefined;
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		await closedOnce(did);
	});

	it("is not done while its Agent works, and is once it rests", async () => {
		const { did, model, work } = world();
		model.setAgentStatus(INSIDE, "working");
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		expect(closes(did)).toEqual([]);
		model.setAgentStatus(INSIDE, "idle");
		work.sweepWorkspacesSoon();
		await vi.advanceTimersByTimeAsync(61_000);
		await closedOnce(did);
	});
});
