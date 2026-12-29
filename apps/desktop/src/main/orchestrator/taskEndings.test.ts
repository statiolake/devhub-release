import { command as git } from "../shell/gitRepository.testKit.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { knownItem } from "../../model/github.testKit.js";
import type { KnownItem } from "../../model/github.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import { FORK_CAP } from "../../model/orchestratorModes.js";
import { describe, expect, it } from "vitest";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { TaskStore } from "./taskStore.js";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { runGit } from "../shell/git.js";
import { disposeWorktreeFolder } from "../shell/worktreeFolder.js";
import { checkTaskWorktrees } from "./taskWorktrees.js";
import { worktreeRemoval } from "../../model/worktrees.js";
import { join } from "node:path";
import type { Leftover, Task, TaskWorktree } from "../../model/tasks.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import {
	escalationState,
	isDraft,
	isPending,
} from "../../model/escalations.js";
import { LeftoverWork } from "./taskEndings.js";
import { RETRY_AFTER_MS } from "../../model/failedAct.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	assignmentWorkflows,
	noticesOf,
	ORCH,
	WORKER,
	OTHER,
	ISSUE_URL,
	withPulls,
	stalls,
	failures,
	retries,
	world,
	forkWorld,
	issue,
	issueAt,
	REC,
	BODY,
	REVIEW_BODY,
} from "./orchestratorWorld.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

describe("the person deletes a task (「タスクを削除」, 「タスクとワークツリーを削除」)", () => {
	it("keeps the worktrees the person kept over a cleanup held at what is left", async () => {
		const kept: boolean[] = [];
		let held = true;
		const run = world({
			finishTaskWork: async (task) => {
				kept.push(task.keepWorktrees === true);
				if (held)
					throw new LeftoverWork([{ root: "/w/x", reason: "?? REPORT.md" }]);
				return [];
			},
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		await expect(
			run.service.endings.deleteTaskByPerson(task.id, {
				keepWorktrees: true,
				discard: false,
			}),
		).rejects.toThrow(/後片付けを止めた/u);
		expect(run.store.task(task.id)?.cleanupHold).toMatchObject({
			what: "外す",
			keepWorktrees: true,
			leftovers: [{ root: "/w/x", reason: "?? REPORT.md" }],
		});
		held = false;
		await run.service.endings.cleanupTask(task.id, true);
		expect(kept).toEqual([true, true]);
		expect(run.store.task(task.id)).toBeUndefined();
	});

	it("deleting only the task keeps its worktrees, also when its cleanup is run again", async () => {
		const asked: { keep: boolean; discard: boolean }[] = [];
		let left = 1;
		const run = world({
			finishTaskWork: async (task) => {
				asked.push({
					keep: task.keepWorktrees === true,
					discard: task.discard === true,
				});
				if (left > 0) {
					left -= 1;
					throw new Error("エージェントを止められない");
				}
				return ["エージェント a1 を止めた"];
			},
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		await expect(
			run.service.endings.deleteTaskByPerson(task.id, {
				keepWorktrees: true,
				discard: false,
			}),
		).rejects.toThrow();
		expect(run.store.task(task.id)?.cleanupHold?.keepWorktrees).toBe(true);
		await retries(run, 1, 1);
		expect(run.store.task(task.id)).toBeUndefined();
		// The next try read the decision: the worktrees kept the second time too.
		expect(asked).toEqual([
			{ keep: true, discard: false },
			{ keep: true, discard: false },
		]);
	});

	it("with its worktrees, discarding only on the forced choice", async () => {
		const asked: { keep: boolean; discard: boolean }[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				asked.push({
					keep: task.keepWorktrees === true,
					discard: task.discard === true,
				});
				return ["worktree /w/x を削除し、ワークスペースを閉じた"];
			},
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		const steps = await run.service.endings.deleteTaskByPerson(task.id, {
			keepWorktrees: false,
			discard: true,
		});
		expect(steps).toEqual(["worktree /w/x を削除し、ワークスペースを閉じた"]);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(asked).toEqual([{ keep: false, discard: true }]);
		expect(run.logs.join("\n")).toMatch(/\[task\.delete\] %1「調査」/u);
	});
});

describe("what waits for the leader about a deleted task", () => {
	it("goes with it: the one line that says it was deleted is left, and is told at its turn", async () => {
		const { run, started, ends, firsts } = forkWorld();
		const forks = run.service.leaderTurns.forks;
		const offer = (id: TaskId) => {
			const text = `[task.notice] %${String(id)} 確かめてください`;
			forks.offer(ORCH, {
				events: [
					{
						type: "task.notice",
						task: { id, title: "調査" },
						text,
						conditions: [],
					},
				],
				texts: [text],
			});
		};
		for (let n = 0; n < FORK_CAP; n++) {
			offer(run.service.tasks.newTask({ title: `先の作業 ${String(n)}` }).id);
			await nextMoment();
			// Its first response is read: the next need not wait for it
			// (one first), and only the cap holds what comes after these.
			run.service.observe();
			await nextMoment();
		}
		expect(started).toHaveLength(FORK_CAP);
		const task = run.service.tasks.newTask({ title: "調査" });
		offer(task.id);
		const waiting = () =>
			forks
				.list()
				.filter((one) => one.state === "queued" && one.tasks.includes(task.id));
		expect(waiting()).toHaveLength(1);
		const before = waiting()[0]!.key;
		await run.service.endings.deleteTaskByPerson(task.id, {
			keepWorktrees: true,
			discard: false,
		});
		expect(waiting()).toHaveLength(1);
		expect(waiting()[0]!.key).not.toBe(before);
		for (const id of [...started]) {
			ends.get(id)!("済み");
			await nextMoment();
			await nextMoment();
		}
		expect(waiting()).toEqual([]);
		expect([...firsts.values()].join("\n")).toContain(
			`マスターが %${String(task.id)}「調査」 を削除しました`,
		);
	});
});

describe("task drop: the leader removes a task with no card; one with an Issue is the main leader's, whoever is assigned", () => {
	const theirs = () => [issue({ assignedToMe: false, assignees: ["carol"] })];

	it("never drops one by itself, however long it sits", () => {
		const run = world({ items: theirs() });
		const task = run.service.tasks.newTask({
			title: "誰かの",
			issue: ISSUE_URL,
		});
		run.clock.jump(24 * 60 * 60_000);
		run.service.observe();
		expect(run.store.task(task.id)).toBeDefined();
	});

	it("drops it: not done, logged, nothing said; the cleanup runs first", async () => {
		const put: number[] = [];
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.tasks.newTask({
			title: "誰かの",
			issue: ISSUE_URL,
		});
		run.service.observe();
		// Any leader's to drop, a fork too, cards or not.
		await run.service.endings.dropTask(task.id);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(put).toEqual([task.id]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「誰かの」dropped by the leader/u),
		);
		expect(run.sent).toEqual([]);
	});

	it("a drop whose cleanup fails is run again by itself, as the drop it was, not a close; the task says when", async () => {
		let left = 1;
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async () => {
				if (left > 0) {
					left -= 1;
					throw new Error(
						"worktree を消せない: /w/x に push していないコミットがある",
					);
				}
				return ["worktree を削除した"];
			},
		});
		const task = run.service.tasks.newTask({
			title: "誰かの",
			issue: ISSUE_URL,
		});
		run.service.observe();
		await expect(run.service.endings.dropTask(task.id)).rejects.toThrow();
		const now = run.clock.now();
		// Nothing apart from the task: it is 待機 until the next try.
		expect(run.notices.size).toBe(0);
		expect(run.service.escalations.all()).toEqual([]);
		expect(run.service.troubles.all()).toEqual([]);
		expect(run.service.states.all().get(task.id)).toMatchObject({
			kind: "waiting",
			on: {
				kind: "retry",
				failed: { act: "cleanup", tries: 1, next: now + RETRY_AFTER_MS[0]! },
			},
		});
		expect(run.service.board.taskWire(run.store.task(task.id)!).retry).toEqual(
			run.store.task(task.id)!.failedActs![0],
		);
		await retries(run, 1, 1);
		// Dropped, not closed: the drop's log, not a close's.
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.logs.join("\n")).toMatch(/\[task\.drop\] %1「誰かの」: /u);
		expect(run.notices.size).toBe(0);
		expect(run.logs.join("\n")).not.toContain("[task.done]");
	});

	it("drops one with no card (a fork is the leader: an investigation before its Issue, a request merged elsewhere)", async () => {
		const put: number[] = [];
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const bare = run.service.tasks.newTask({ title: "API 500 の調査" });
		await run.service.endings.dropTask(bare.id);
		expect(run.store.task(bare.id)).toBeUndefined();
		expect(put).toEqual([bare.id]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「API 500 の調査」dropped by the leader/u),
		);
		expect(run.sent).toEqual([]);
	});

	it("drops one with a card for any leader, a fork too (duplicates), and refuses one with anything running; an idle agent is stopped by the cleanup", async () => {
		const put: string[][] = [];
		const run = world({
			items: theirs(),
			workflows: assignmentWorkflows,
			finishTaskWork: async (task) => {
				put.push([...task.agentIds]);
				return [];
			},
		});
		const mine = run.service.tasks.newTask({
			title: "自分の",
			issue: "https://github.com/acme/app/issues/124",
		});
		run.invariant.items = [
			...theirs(),
			issueAt("https://github.com/acme/app/issues/124", {
				title: "自分の",
			}),
		];
		run.service.observe();
		const worked = run.service.tasks.newTask({
			title: "着手済み",
			issue: ISSUE_URL,
		});
		run.service.tasks.bindTask(worked.id, WORKER);
		run.status(WORKER, "working");
		await expect(run.service.endings.dropTask(worked.id)).rejects.toThrow(
			/動いているものがある/u,
		);
		expect(run.store.task(worked.id)).toBeDefined();
		expect(run.store.task(mine.id)).toBeDefined();
		expect(put).toEqual([]);
		run.status(WORKER, "idle");
		await run.service.endings.dropTask(worked.id);
		expect(put).toEqual([[WORKER]]);
		expect(run.store.task(worked.id)).toBeUndefined();
		await run.service.endings.dropTask(mine.id);
		expect(run.store.task(mine.id)).toBeUndefined();
	});

	// An agent moved to another task is no
	// longer the dropped task's; the drop says what its cleanup did.
	it("leaves an agent moved to another task alone, and answers with the cleanup's steps", async () => {
		const put: string[][] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push([...task.agentIds]);
				return task.agentIds.map((one) => `エージェント ${one} を止めた`);
			},
		});
		const old = run.service.tasks.newTask({ title: "調査" });
		run.service.tasks.bindTask(old.id, WORKER);
		const next = run.service.tasks.newTask({ title: "修正" });
		run.service.tasks.bindTask(next.id, WORKER);
		const dropped = await run.service.endings.dropTask(old.id);
		expect(put).toEqual([[]]);
		expect(dropped).toMatchObject({ steps: [], closed: { how: "外す" } });
		expect(run.store.task(next.id)?.agents.map((one) => one.agentId)).toEqual([
			WORKER,
		]);
		const other = run.service.tasks.newTask({ title: "別" });
		run.service.tasks.bindTask(other.id, WORKER);
		expect(await run.service.endings.dropTask(other.id)).toMatchObject({
			steps: [`エージェント ${WORKER} を止めた`],
		});
	});

	it("a leader drops any task with nothing running (its housekeeping), never closes one as done", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "重複" });
		await run.service.endings.dropTask(task.id);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.logs).toContainEqual(
			expect.stringMatching(/%1「重複」dropped by the leader/u),
		);
	});
});

describe("completion: one evaluator, then the cleanup, always (docs/orchestrator.md, 「Completion」)", () => {
	const URL = "https://github.com/acme/app/issues/5";
	const card = (state: "open" | "closed") =>
		issueAt(URL, { title: "移行", state });
	const setup = (
		state: "open" | "closed",
		finish?: (task: {
			readonly id: number;
			readonly agentIds: readonly AgentId[];
			readonly discard?: true;
		}) => Promise<readonly string[]>,
		/** What is left in its worktrees, read again (`readLeftovers`); absent: nothing. */
		read?: () => readonly Leftover[],
	) => {
		const finished: {
			id: number;
			agentIds: readonly AgentId[];
			discard?: true;
		}[] = [];
		const run = world({
			items: [card(state)],
			finishTaskWork: async (task) => {
				finished.push({
					id: task.id,
					agentIds: [...task.agentIds],
					...(task.discard === true ? { discard: true as const } : {}),
				});
				return finish === undefined
					? ["エージェントを止めた", "worktree を削除した"]
					: finish(task);
			},
			...(read === undefined
				? {}
				: { readLeftovers: () => Promise.resolve(read()) }),
		});
		const task = run.service.tasks.newTask({ title: "移行", issue: URL });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.observe();
		/** The member's `task done`: its `done` escalation. */
		const report = async () =>
			run.service.escalations.byId(
				(
					await run.inTurn(() =>
						run.service.endings.finishTask(task.id, {
							markdown: REVIEW_BODY,
							agentId: WORKER,
						}),
					)
				).escalation!.id,
			)!;
		return { run, task, report, finished };
	};

	it("完了 on the done escalation closes it by rule: its agents stopped, its worktrees removed", async () => {
		const { run, task, report, finished } = setup("open");
		const asked = await report();
		await run.service.answers.give(asked.id, "完了", "完了");
		await nextMoment();
		expect(finished).toEqual([{ id: task.id, agentIds: [WORKER] }]);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.logs.join("\n")).toContain("worktree を削除した");
	});

	it("the master's 「完了」 ends the task with the answer: DevHub restarting while its cleanup runs, the first pass after it closes the task — level, nothing lost", async () => {
		const { run, task, report } = setup(
			"open",
			() => new Promise(() => undefined),
		);
		const asked = await report();
		await run.service.answers.give(asked.id, "完了", "完了");
		await nextMoment();
		// Its cleanup never ends in this run: the task is ended, written so.
		expect(run.store.task(task.id)?.cleanupHold).toMatchObject({
			what: "完了",
			why: "マスターの「完了」",
			leftovers: [],
		});
		// Nothing goes to its member meanwhile: its work is over.
		const before = run.to.length;
		run.later(61_000);
		await nextMoment();
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		const finished: number[] = [];
		const again = world({
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(tasksJson(run.store.file)))),
			),
			items: [card("open")],
			finishTaskWork: async (one) => {
				finished.push(one.id);
				return ["worktree を削除した"];
			},
			start: run.clock.now(),
		});
		again.later(1_000);
		await nextMoment();
		expect(finished).toEqual([task.id]);
		expect(again.store.task(task.id)).toBeUndefined();
		expect(again.service.taskFinished(task.id)).toBe(true);
	});

	it("a close whose cleanup failed is run again at its time, and by the first pass after a restart", async () => {
		let fails = true;
		const { run, task, report } = setup("open", async () => {
			if (fails) throw new Error("git worktree remove が失敗した");
			return ["worktree を削除した"];
		});
		await run.service.answers.give((await report()).id, "完了", "完了");
		await nextMoment();
		expect(failures(run, task.id)).toEqual([["cleanup", 1]]);
		await retries(run, 1, 1);
		expect(failures(run, task.id)).toEqual([["cleanup", 2]]);
		expect(run.store.task(task.id)?.cleanupHold?.what).toBe("完了");
		fails = false;
		const finished: number[] = [];
		const again = world({
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(tasksJson(run.store.file)))),
			),
			items: [card("open")],
			finishTaskWork: async (one) => {
				finished.push(one.id);
				return ["worktree を削除した"];
			},
			start: run.clock.now() + 1_000,
		});
		again.later(1_000);
		await nextMoment();
		expect(finished).toEqual([task.id]);
		expect(again.store.task(task.id)).toBeUndefined();
	});

	it("a cleanup that failed half way is run again for the worktrees its decision holds, though nothing shows them any more", async () => {
		const worktree = {
			machine: THIS_MACHINE,
			root: "/w/x",
			mainWorktree: "/w/app",
		};
		const asked: (readonly TaskWorktree[])[] = [];
		// Its agents stopped by the first try, its Workspace shows no more.
		let open = true;
		const run = world({
			taskWorktrees: async () => (open ? [worktree] : []),
			finishTaskWork: async (task) => {
				asked.push(task.worktrees);
				if (open) {
					open = false;
					throw new Error("git worktree remove が失敗した");
				}
				return ["worktree /w/x を削除した"];
			},
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		await expect(run.service.endings.dropTask(task.id)).rejects.toThrow();
		const stored: Task = JSON.parse(
			JSON.stringify(run.store.task(task.id)),
		) as Task;
		expect(stored.cleanupHold?.worktrees).toEqual([worktree]);
		// A restart loses nothing of it.
		const again = world({
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(tasksJson(run.store.file)))),
			),
			taskWorktrees: async () => [],
			finishTaskWork: async (one) => {
				asked.push(one.worktrees);
				return ["worktree /w/x を削除した"];
			},
			start: run.clock.now() + 1_000,
		});
		again.later(1_000);
		await nextMoment();
		expect(asked).toEqual([[worktree], [worktree]]);
		expect(again.store.task(task.id)).toBeUndefined();
	});

	it("a cleanup stops nothing while the task's worktrees cannot be read: it fails, saying why", async () => {
		let ran = 0;
		const run = world({
			taskWorktrees: () => Promise.reject(new Error("/w/x を読めなかった")),
			finishTaskWork: async () => {
				ran += 1;
				return [];
			},
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		await expect(run.service.endings.dropTask(task.id)).rejects.toThrow(
			/\/w\/x を読めなかった/u,
		);
		expect(ran).toBe(0);
		expect(run.store.task(task.id)).toBeDefined();
	});

	it("a cleanup that keeps failing is run again wider and wider apart, without a limit: the third failure in a row is the task's own report, one, saying the last try and the next; a try that works closes both", async () => {
		let fails = true;
		const { run, task, report, finished } = setup("closed", async () => {
			if (fails)
				throw new Error(
					"/w/x を閉じられなかった: git worktree remove が失敗した (a.ts: Permission denied)",
				);
			return ["worktree を削除した"];
		});
		const asked = await report();
		const before = run.to.length;
		await run.service.answers.give(asked.id, "完了", "完了");
		await nextMoment();
		expect(run.store.task(task.id)).toBeDefined();
		expect(finished).toHaveLength(1);
		expect(failures(run, task.id)).toEqual([["cleanup", 1]]);
		// Not before its time, however many passes come.
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(5_000);
			await nextMoment();
		}
		expect(finished).toHaveLength(1);
		run.later(5_000);
		await nextMoment();
		await nextMoment();
		expect(finished).toHaveLength(2);
		expect(stalls(run)).toEqual([]);
		await retries(run, 2, 1);
		// The task's own report, blocking it, and why it failed.
		expect(finished).toHaveLength(3);
		expect(stalls(run)).toEqual([[task.id, "failed cleanup"]]);
		const [raised] = run.service.troubles.all().filter(troubleOpen);
		expect(raised).toMatchObject({
			taskId: task.id,
			blocking: true,
			origin: "devhub",
		});
		expect(raised!.markdown).toContain("> 権限がありません");
		expect(raised!.reason?.message).toContain(
			"git worktree remove が失敗した (a.ts: Permission denied)",
		);
		expect(raised!.title).toContain("3 回続けて失敗");
		expect(run.service.states.all().get(task.id)?.kind).toBe("answer");
		// Said nowhere else, and nothing to its member: its work is over.
		expect([...run.notices.keys()].join()).not.toContain(`%${String(task.id)}`);
		expect(
			run.service.escalations.all().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		// Tried on under the report, its words kept to the last try.
		await retries(run, 3, 10);
		expect(finished).toHaveLength(13);
		run.later(1_000);
		expect(stalls(run)).toEqual([[task.id, "failed cleanup"]]);
		expect(run.service.troubles.trouble(raised!.id)?.title).toContain(
			"13 回続けて失敗",
		);
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		fails = false;
		await retries(run, 13, 1);
		expect(finished).toHaveLength(14);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe("over");
	});

	it("work left in a worktree holds the close for the leader, never the person: nothing discarded, the task 待機 (後片付け待ち), the notice cleanup_leftovers lists what is left; task cleanup --discard closes it", async () => {
		const leftovers = [
			{ root: "/w/x", reason: "?? notes/investigation.md" },
			{ root: "/w/x", reason: " M src/a.ts" },
		];
		const { run, task, report, finished } = setup(
			"open",
			async (one) => {
				if (one.discard !== true) throw new LeftoverWork(leftovers);
				return ["残っていた作業を捨てる", "worktree を削除した"];
			},
			() => leftovers,
		);
		await nextMoment();
		const asked = await report();
		const before = run.to.length;
		await run.service.answers.give(asked.id, "完了", "完了");
		await nextMoment();
		// Held: open, its close decided and kept, nothing discarded.
		expect(run.store.task(task.id)).toMatchObject({
			cleanupHold: { what: "完了", why: "マスターの「完了」", leftovers },
		});
		expect(finished).toEqual([{ id: task.id, agentIds: [WORKER] }]);
		// Nothing goes to the person: no escalation open. The board marks
		// it held, whatever its state (the leader's notice turn: 確認中).
		expect(
			run.service.escalations
				.all()
				.filter((one) => isPending(one) || isDraft(one)),
		).toEqual([]);
		const wire = run.service.board.wire();
		expect(
			wire.tasks.find((one) => one.id === task.id)?.cleanupHold,
		).toMatchObject({ what: "完了", leftovers });
		// The leader's notice: what is left, and how to settle it.
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(60_000);
			await nextMoment();
			run.service.observe();
			await nextMoment();
		}
		const told = run.sent.filter(
			(text) =>
				text.includes(`[task.notice] %${String(task.id)}`) &&
				text.includes("cleanup_leftovers"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain("?? notes/investigation.md");
		expect(told[0]).toContain(`task cleanup ${String(task.id)} --discard`);
		// Never retried by the pass, nor anything to its member.
		expect(finished).toHaveLength(1);
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		// The leader acts in its turn on the notice. Without --discard, work
		// still left: held again, said.
		await expect(
			run.service.endings.cleanupTask(task.id, false),
		).rejects.toThrow(/worktree に作業が残っている.*notes\/investigation\.md/u);
		expect(run.store.task(task.id)?.cleanupHold?.what).toBe("完了");
		// --discard: closed, what was left discarded.
		await expect(run.service.endings.cleanupTask(task.id, true)).resolves.toBe(
			"完了",
		);
		expect(finished.at(-1)).toEqual({
			id: task.id,
			agentIds: [WORKER],
			discard: true,
		});
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		// Its turn over with the condition gone: nothing climbs to the master.
		run.routerDone();
		await nextMoment();
		expect(
			run.service.troubles.all().filter((one) => troubleOpen(one)),
		).toEqual([]);
	});

	it("a held cleanup stays the leader's while it acts: its member committing, or its question to the person, holds the notice (observed, not told); work committed, task cleanup closes it without discarding", async () => {
		let left: readonly Leftover[] = [{ root: "/w/x", reason: "?? REPORT.md" }];
		const { run, task, report, finished } = setup(
			"closed",
			async () => {
				if (left.length > 0) throw new LeftoverWork(left);
				return ["worktree を削除した"];
			},
			() => left,
		);
		await nextMoment();
		run.service.leaderTurns.assign(ORCH);
		await run.service.answers.give((await report()).id, "完了", "完了");
		await nextMoment();
		expect(run.store.task(task.id)?.cleanupHold).toMatchObject({
			what: "完了",
		});
		run.service.observe();
		await nextMoment();
		const kinds = () => noticesOf(run, task.id).map((one) => one.kind);
		expect(kinds()).toContain("cleanup_leftovers");
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[task.notice] %${String(task.id)}`) &&
					text.includes("cleanup_leftovers"),
			).length;
		// Its member at work (committing at the leader's word): the condition
		// stands, observed, and is not told; task cleanup waits for it.
		run.status(WORKER, "working");
		await nextMoment();
		const whileWorking = told();
		run.later(61_000);
		await nextMoment();
		run.routerDone();
		await nextMoment();
		expect(kinds()).toContain("cleanup_leftovers");
		expect(told()).toBe(whileWorking);
		await expect(
			run.service.endings.cleanupTask(task.id, false),
		).rejects.toThrow(/動いているものがある/u);
		// The leader asks the person while the member works: the notice
		// waits for that answer, its draft shown once the member stops.
		const asked = run.raiseDraft({
			origin: "leader",
			kind: "question",
			// Its own buttons (escalation new --option).
			options: ["すすめてよい", "直してほしい"],
			recommendation: { ...REC, option: "すすめてよい" },
			taskId: task.id,
			agentId: WORKER,
			title: "未 push の REPORT.md を捨ててよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		await nextMoment();
		run.service.observe();
		await nextMoment();
		run.routerDone();
		await nextMoment();
		const whileAsked = told();
		expect(escalationState(run.service.escalations.byId(asked.id)!)).toBe(
			"open",
		);
		run.later(61_000);
		await nextMoment();
		run.routerDone();
		await nextMoment();
		expect(kinds()).toContain("cleanup_leftovers");
		expect(told()).toBe(whileAsked);
		await run.service.answers.give(asked.id, "残して", "直してほしい");
		await nextMoment();
		// The leader's turn on the answer over: nobody at work, nothing open.
		// Told to the leader already, it goes up the ladder: the master's
		// trouble, now and not before.
		const raised = () =>
			run.logs.some((line) =>
				/cleanup_leftovers not settled by the member nor the leader/u.test(
					line,
				),
			);
		expect(raised()).toBe(false);
		run.routerDone();
		await nextMoment();
		expect(raised()).toBe(true);
		// Committed and pushed: task cleanup closes it, nothing discarded.
		left = [];
		await expect(run.service.endings.cleanupTask(task.id, false)).resolves.toBe(
			"完了",
		);
		expect(finished.at(-1)).toEqual({ id: task.id, agentIds: [WORKER] });
		expect(run.store.task(task.id)).toBeUndefined();
	});

	it("a held cleanup's report is DevHub's, for the hold: 閉じる only closes it and it is raised again at once while work is left; 再試行 runs the cleanup again, discarding nothing; the work pushed, the worktrees read again withdraw it (over) and the next pass closes the task", async () => {
		let left: readonly Leftover[] = [{ root: "/w/x", reason: "?? REPORT.md" }];
		const { run, task, report, finished } = setup(
			"closed",
			async (one) => {
				if (left.length > 0 && one.discard !== true)
					throw new LeftoverWork(left);
				return ["worktree を削除した"];
			},
			() => left,
		);
		run.service.leaderTurns.assign(ORCH);
		await run.service.answers.give((await report()).id, "完了", "完了");
		await nextMoment();
		expect(run.store.task(task.id)?.cleanupHold?.leftovers).toEqual(left);
		const open = () =>
			run.service.troubles
				.all()
				.filter((one) => one.taskId === task.id && troubleOpen(one));
		/** Passes, each with the leader's turn over, until a report stands (or `n` passes). */
		const passes = async (n: number) => {
			for (let pass = 0; pass < n && open().length === 0; pass += 1) {
				run.service.observe();
				run.routerDone();
				await nextMoment();
			}
		};
		// The leader is told first; nobody settles it: the master's rung.
		await passes(6);
		const first = open();
		expect(first).toHaveLength(1);
		expect(first[0]).toMatchObject({
			origin: "devhub",
			blocking: true,
			condition: {
				subject: `task ${String(task.id)}`,
				kind: "cleanup_leftovers",
			},
		});
		// Its words say what each button does, and the one command that
		// discards.
		expect(first[0]!.markdown).toContain(
			`devhub --tell task cleanup ${String(task.id)} --discard`,
		);
		expect(first[0]!.markdown).toContain("「閉じる」: この報告を閉じるだけ");
		// And what is left, which is what they decide about.
		expect(first[0]!.markdown).toContain(
			"- 残っている作業:\n  - x: `?? REPORT.md`",
		);
		// 閉じる: closed, nothing run, nothing discarded — and, work still
		// left, the pass it is done in raises it again: the task is never
		// left with nothing standing.
		const ran = finished.length;
		run.service.troubles.handleTrouble(first[0]!.id, "close");
		expect(run.service.troubles.trouble(first[0]!.id)?.handled?.how).toBe(
			"close",
		);
		await passes(3);
		const again = open();
		expect(again).toHaveLength(1);
		expect(again[0]!.id).not.toBe(first[0]!.id);
		expect(again[0]!.condition).toEqual(first[0]!.condition);
		expect(finished).toHaveLength(ran);
		// Not raised a third time while it stands: one per condition.
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			run.service.observe();
			run.routerDone();
			await nextMoment();
		}
		expect(open().map((one) => one.id)).toEqual([again[0]!.id]);
		// 再試行: the cleanup run again now, discarding nothing; work still
		// left, held again, and reported again.
		run.service.troubles.handleTrouble(again[0]!.id, "retry");
		await nextMoment();
		expect(finished.at(-1)).toEqual({ id: task.id, agentIds: [WORKER] });
		expect(run.store.task(task.id)?.cleanupHold?.leftovers).toEqual(left);
		await passes(3);
		const third = open();
		expect(third).toHaveLength(1);
		expect(third[0]!.id).not.toBe(again[0]!.id);
		// The work committed and pushed (by anyone): once the worktrees are
		// read again, the hold holds nothing — the report withdrawn as
		// `over`, on its task (not moved to one of its own), and the task
		// closed as decided, nothing discarded.
		left = [];
		const before = run.store.tasks().length;
		run.later(31_000);
		run.service.observe();
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(run.service.troubles.trouble(third[0]!.id)).toMatchObject({
			taskId: task.id,
			blocking: true,
			handled: { how: "over" },
		});
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(finished.at(-1)).toEqual({ id: task.id, agentIds: [WORKER] });
		expect(run.store.tasks().length).toBe(before - 1);
		expect(
			run.service.troubles.all().filter((one) => troubleOpen(one)),
		).toEqual([]);
	});

	it("a worktree read clean and left with the same work again before the task is closed is a new hold: the report on the first is over, the leader is told of the second, and the person hears of it only after", async () => {
		const work: readonly Leftover[] = [
			{ root: "/w/x", reason: "?? REPORT.md" },
		];
		let left = work;
		const { run, task, report } = setup(
			"closed",
			async () => {
				// Written again before the cleanup that follows a clean reading.
				left = work;
				throw new LeftoverWork(work);
			},
			() => left,
		);
		run.service.leaderTurns.assign(ORCH);
		await run.service.answers.give((await report()).id, "完了", "完了");
		await nextMoment();
		const open = () =>
			run.service.troubles
				.all()
				.filter((one) => one.taskId === task.id && troubleOpen(one));
		const told = () =>
			run.sent.filter((text) => text.includes("cleanup_leftovers")).length;
		const passes = async (until: () => boolean) => {
			for (let pass = 0; pass < 6 && !until(); pass += 1) {
				run.service.observe();
				run.routerDone();
				await nextMoment();
			}
		};
		await passes(() => open().length > 0);
		const [first] = open();
		expect(told()).toBe(1);
		left = [];
		run.later(31_000);
		run.service.observe();
		await nextMoment();
		await passes(() => told() > 1);
		expect(run.store.task(task.id)?.cleanupHold?.leftovers).toEqual(work);
		expect(run.service.troubles.trouble(first!.id)?.handled?.how).toBe("over");
		expect(told()).toBe(2);
		expect(open()).toEqual([]);
		await passes(() => open().length > 0);
		expect(open()).toHaveLength(1);
		expect(told()).toBe(2);
	});

	it("against real git: an untracked file and an unpushed commit hold the close, listed; task cleanup refuses while they are left, the hold read again; --discard removes the worktree, its branch and commits kept, and closes the task", async () => {
		const parent = await realpath(
			await mkdtemp(join(tmpdir(), "devhub-cleanup-")),
		);
		try {
			const remote = join(parent, "remote.git");
			const repository = join(parent, "app");
			const worktree = join(parent, "app_fix");
			await runGit(git, ["init", "--bare", "-b", "main", remote]);
			await runGit(git, ["init", "-b", "main", repository]);
			writeFileSync(join(repository, "README.md"), "app\n");
			await runGit(git, ["add", "."], { cwd: repository });
			await runGit(git, ["commit", "-m", "first"], { cwd: repository });
			await runGit(git, ["remote", "add", "origin", remote], {
				cwd: repository,
			});
			await runGit(git, ["push", "-u", "origin", "main"], {
				cwd: repository,
			});
			await runGit(git, ["worktree", "add", "-b", "fix", worktree], {
				cwd: repository,
			});
			writeFileSync(join(worktree, "fix.ts"), "export {};\n");
			await runGit(git, ["add", "."], { cwd: worktree });
			await runGit(git, ["commit", "-m", "the fix"], { cwd: worktree });
			await runGit(git, ["push", "-u", "origin", "fix"], { cwd: worktree });
			// Left behind: a commit not pushed, and an investigation's notes.
			writeFileSync(join(worktree, "later.ts"), "export {};\n");
			await runGit(git, ["add", "."], { cwd: worktree });
			await runGit(git, ["commit", "-m", "not pushed"], { cwd: worktree });
			const unpushed = (
				await runGit(git, ["rev-parse", "HEAD"], { cwd: worktree })
			).trim();
			writeFileSync(join(worktree, "investigation.md"), "notes\n");
			// The app's cleanup, its git half: the worktrees read now, then
			// each removed as the close removes it (`worktreeRemoval`).
			const { run, task, report } = setup("open", async (one) => {
				const read = await checkTaskWorktrees(
					[{ root: worktree, git }],
					one.discard === true,
				);
				for (const [root, left] of read)
					await disposeWorktreeFolder(
						git,
						repository,
						root,
						worktreeRemoval(left) === "remove-anyway",
					);
				return ["worktree を削除した"];
			});
			await run.service.answers.give((await report()).id, "完了", "完了");
			const hold = () => run.store.task(task.id)?.cleanupHold?.leftovers;
			// The cleanup reads git: real processes, not a tick. Decided at
			// once (nothing left yet), held once git is read.
			for (let wait = 0; wait < 500 && (hold()?.length ?? 0) === 0; wait += 1)
				await new Promise((resolve) => setTimeout(resolve, 10));
			expect(hold()).toEqual([
				{ root: worktree, reason: "?? investigation.md" },
				{
					root: worktree,
					reason:
						"push していないコミット 1 件（ブランチ fix。worktree を消してもブランチとコミットは残る）",
				},
			]);
			expect(
				run.service.troubles.all().filter((one) => troubleOpen(one)),
			).toEqual([]);
			// More left since: refused, nothing removed, the hold read again.
			writeFileSync(join(worktree, "scratch.log"), "x\n");
			run.routerDone();
			await expect(
				run.service.endings.cleanupTask(task.id, false),
			).rejects.toThrow(/scratch\.log/u);
			expect(hold()).toContainEqual({
				root: worktree,
				reason: "?? scratch.log",
			});
			expect(existsSync(worktree)).toBe(true);
			// --discard: the worktree gone, the branch and its commit kept.
			await expect(
				run.service.endings.cleanupTask(task.id, true),
			).resolves.toBe("完了");
			expect(existsSync(worktree)).toBe(false);
			expect(
				(
					await runGit(git, ["rev-parse", "refs/heads/fix"], {
						cwd: repository,
					})
				).trim(),
			).toBe(unpushed);
			expect(run.store.task(task.id)).toBeUndefined();
			expect(run.service.taskFinished(task.id)).toBe(true);
		} finally {
			rmSync(parent, { recursive: true, force: true });
		}
	});

	it("task cleanup is refused on a task whose cleanup holds nothing", async () => {
		const { run, task } = setup("open");
		await expect(
			run.service.endings.cleanupTask(task.id, true),
		).rejects.toThrow(/後片付けは止まっていない/u);
		expect(run.store.task(task.id)).toBeDefined();
	});

	it("「再試行」 on a failed cleanup's report runs that close again at once: failing, it is reported again at once; working, the task closes, once", async () => {
		let left = 4;
		const { run, task, report, finished } = setup("closed", async () => {
			if (left > 0) {
				left -= 1;
				throw new Error(
					"/w/x を閉じられなかった: git worktree remove が失敗した (a.ts: Permission denied)",
				);
			}
			return ["worktree を削除した"];
		});
		const asked = await report();
		const before = run.to.length;
		await run.service.answers.give(asked.id, "完了", "完了");
		await nextMoment();
		await retries(run, 1, 2);
		const open = () => run.service.troubles.all().filter(troubleOpen);
		expect(finished).toHaveLength(3);
		expect(open()).toHaveLength(1);
		const first = open()[0]!.id;
		// While it still fails (the person's 完了 is not lost): said again.
		run.service.troubles.handleTrouble(first, "retry");
		await nextMoment();
		await nextMoment();
		expect(finished).toHaveLength(4);
		expect(run.store.task(task.id)).toBeDefined();
		expect(open()).toHaveLength(1);
		expect(open()[0]!.id).not.toBe(first);
		// Fixed: it closes, once (the pass's own evaluation of its complete
		// workflow does not run a second cleanup).
		run.service.troubles.handleTrouble(open()[0]!.id, "retry");
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(finished).toHaveLength(5);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(open()).toEqual([]);
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
	});

	it("a task being closed is left alone however long its cleanup runs: nothing to its member, before a failure of it and after", async () => {
		let fail: (error: Error) => void = () => undefined;
		const { run, task, report } = setup(
			"closed",
			() =>
				new Promise((_done, reject) => {
					fail = reject;
				}),
		);
		const asked = await report();
		const before = run.to.length;
		await run.service.answers.give(asked.id, "完了", "完了");
		// Passes while the cleanup runs: an idle member on an open task with
		// nothing shown would be told no_progress; this one is being closed.
		for (let pass = 0; pass < 5; pass++) {
			run.later(10 * 60_000);
			await nextMoment();
		}
		const toMember = () =>
			run.to.slice(before).filter((one) => one.agent === WORKER);
		expect(toMember()).toEqual([]);
		fail(new Error("worktree を消せない: /w/x: Permission denied"));
		await nextMoment();
		expect(run.store.task(task.id)?.failedActs?.[0]?.reason).toEqual({
			message: "worktree を消せない: /w/x: Permission denied",
			shown: "権限がありません",
		});
		for (let pass = 0; pass < 5; pass++) {
			run.later(10 * 60_000);
			await nextMoment();
		}
		expect(run.store.task(task.id)).toBeDefined();
		expect(toMember()).toEqual([]);
	});

	it("a run of the task queued behind max_running before its cleanup began never starts", async () => {
		let finish: (steps: readonly string[]) => void = () => undefined;
		const run = world({
			maxRunning: 1,
			finishTaskWork: () =>
				new Promise((done) => {
					finish = done;
				}),
		});
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, OTHER);
		run.status(OTHER, "working");
		const task = run.service.tasks.newTask({ title: "定時", ephemeral: true });
		run.service.tasks.bindTask(task.id, WORKER);
		run.later(10 * 60_000);
		await nextMoment();
		const queued = run.logs.length;
		const before = run.to.length;
		const closing = run.service.endings.finishTask(task.id, {
			markdown: "確認した",
		});
		// The slot frees while the cleanup runs: what was queued for the task
		// is dropped, not started.
		run.status(OTHER, "idle");
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		finish(["片付けた"]);
		await closing;
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.logs.slice(queued).join("\n")).not.toMatch(
			new RegExp(`\\[run\\.start\\] %${String(task.id)}: (?!.*dropped)`, "u"),
		);
	});

	it("直してほしい puts nothing away", async () => {
		const { run, task, report, finished } = setup("closed");
		await run.service.answers.give(
			(await report()).id,
			"直してほしい",
			"直してほしい",
		);
		expect(finished).toEqual([]);
		expect(run.store.task(task.id)).toBeDefined();
	});
});

describe('done = "auto": DevHub closes the task by rule where the state says (docs/orchestrator.md, 「Completion」)', () => {
	const PR = "https://github.com/acme/app/pull/9";
	const items = (
		issueState: "open" | "closed",
		prState: "open" | "merged" | undefined,
	): KnownItem[] => [
		issue({ state: issueState, related: [PR] }),
		...(prState === undefined
			? []
			: [knownItem(PR, { state: prState, assignedToMe: true })]),
	];
	const work = {
		name: "work",
		work: "active" as const,
		primary_entry_point: true as const,
		entry: { lane: "Todo" },
		when: [{ fact: "issue.state" as const, equals: "open" }],
	};
	const setup = (
		states: NonNullable<OrchestratorConfig["github"]["workflows"]>[string],
	) => {
		const finished: number[] = [];
		const run = world({
			items: items("open", "open"),
			finishTaskWork: async (task) => {
				finished.push(task.id);
				return ["エージェントを止めた"];
			},
			workflows: { "acme/7": [work, ...states] },
		});
		const task = run.service.tasks.newTask({ title: "移行", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		withPulls(run, run.store.task(task.id)!, [PR]);
		run.service.observe();
		const workflow = () =>
			run.service.board.taskWire(run.store.task(task.id)!).workflow;
		const pass = async (
			issueState: "open" | "closed",
			pr?: "open" | "merged",
		) => {
			run.invariant.items = items(issueState, pr);
			run.service.observe();
			await nextMoment();
		};
		return { run, task, finished, workflow, pass };
	};

	it("closes, with no agent's turn, once its when holds — every card closed (cards.all_closed) — and not before", async () => {
		const { run, task, finished, workflow, pass } = setup([
			{
				name: "完了",
				done: "auto",
				when: [
					{ fact: "issue.state", equals: "closed" },
					{ fact: "cards.all_closed", equals: true },
				],
			},
			{
				name: "閉じたが PR が開いている",
				work: "paused",
				when: [
					{ fact: "issue.state", equals: "closed" },
					{ fact: "cards.all_closed", equals: false },
				],
			},
		]);
		await pass("closed", "open");
		expect(workflow()).toMatchObject({
			reading: {
				kind: "matched",
				state: {
					name: "閉じたが PR が開いている",
				},
			},
		});
		expect(finished).toEqual([]);
		expect(run.store.task(task.id)).toBeDefined();
		const turns = run.to.length;
		await pass("closed", "merged");
		expect(finished).toEqual([task.id]);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		// Closed by rule: nobody was asked to do it.
		expect(run.to.slice(turns).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
	});

	it("closes by the state's own when alone: nothing built in waits for the cards", async () => {
		const { run, task, finished, pass } = setup([
			{
				name: "完了",
				done: "auto",
				when: [{ fact: "issue.state", equals: "closed" }],
			},
		]);
		await pass("closed", "open");
		expect(finished).toEqual([task.id]);
		expect(run.store.task(task.id)).toBeUndefined();
	});

	it("leaves the state unread while a card is not read: nothing closed", async () => {
		const { run, task, finished, workflow, pass } = setup([
			{
				name: "完了",
				done: "auto",
				when: [
					{ fact: "issue.state", equals: "closed" },
					{ fact: "cards.all_closed", equals: true },
				],
			},
		]);
		await pass("closed", undefined);
		expect(workflow()).toMatchObject({ reading: { kind: "notRead" } });
		expect(finished).toEqual([]);
		expect(run.store.task(task.id)).toBeDefined();
	});
});

describe("a done task holds nothing (docs/orchestrator.md, 「Completion」)", () => {
	/**
	 * `n` tasks, each worked by its own member — the person's direct talk to
	 * it, a leader turn acting on it, a commit read at its turn's end —
	 * declared done, closed by the person's 「完了」 and its member gone.
	 */
	const shot = {
		name: "shot.png",
		bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]),
	};
	const finish = async (n: number) => {
		let head = 0;
		const run = world({
			finishTaskWork: async () => ["片付けた"],
			branchHeads: async () => ({ HEAD: `h${String(head++)}` }),
		});
		for (let i = 0; i < n; i++) {
			const agent = anAgentId(
				`${String(i).padStart(8, "0")}-1111-4000-8000-000000000000`,
			);
			run.agents.push({
				id: anAgentId(agent),
				name: `m${String(i)}`,
				workspaceId: aWorkspaceId(`w${String(i)}`),
				status: "idle",
				close: "idle",
				presentation: "gui",
			});
			const task = run.service.tasks.newTask({ title: `t${String(i)}` });
			run.service.tasks.bindTask(task.id, anAgentId(agent));
			await run.inTurn(() => undefined, anAgentId(agent));
			run.service.memberWords.instruct(task.id, "これも見て ![](shot.png)", [
				shot,
			]);
			await run.inTurn(() => undefined, anAgentId(agent));
			run.service.directTalk.personSent(anAgentId(agent));
			run.status(agent, "working");
			run.status(agent, "idle");
			await nextMoment();
			const done = await run.inTurn(
				() =>
					run.service.endings.finishTask(task.id, {
						markdown: REVIEW_BODY,
						agentId: anAgentId(agent),
					}),
				anAgentId(agent),
			);
			run.service.leaderTurns.leaderTurnActed({
				tasks: [task.id],
				escalations: [done.escalation!.id],
			});
			// The direct talk ends (the report is shown to the person once
			// nobody works on the task: its member's turn on the words it is
			// left with over).
			run.service.directTalk.setDirectTalk(anAgentId(agent), false);
			run.status(agent, "working");
			run.status(agent, "idle");
			await nextMoment();
			await run.service.answers.give(done.escalation!.id, "完了", "完了");
			await nextMoment();
			expect(run.store.task(task.id)).toBeUndefined();
			run.routerDone();
			run.agents.splice(
				run.agents.findIndex((one) => one.id === agent),
				1,
			);
			run.later(1_000);
			await nextMoment();
		}
		const folders = (kind: string) => {
			try {
				return readdirSync(join(run.devhubRoot, kind)).length;
			} catch {
				return 0;
			}
		};
		return {
			retained: run.service.retainedCounts(),
			folders: { tasks: folders("tasks"), escalations: folders("escalations") },
			escalations: run.store.file.escalations.length,
			store: JSON.stringify(run.store.file).length,
		};
	};

	it("what the service holds after 150 finished tasks is what it holds after 60: nothing keyed by a closed task, a gone agent or an escalation the store let go", async () => {
		const few = await finish(60);
		const many = await finish(150);
		expect(many.retained).toEqual(few.retained);
		// The store keeps the open work and its last closed escalations only
		// (past both counts here); what a leader turn did on one is kept
		// while it is (`#handledAt`), the rest by the open work alone.
		expect(many.escalations).toBe(few.escalations);
		// On disk too: a closed task's folder goes, an escalation's with it
		// once the store lets it go.
		expect(many.folders).toEqual(few.folders);
		expect(many.folders.tasks).toBe(0);
		expect(many.folders.escalations).toBeLessThanOrEqual(many.escalations);
		const { handledAt, ...rest } = many.retained;
		expect(handledAt).toBeLessThanOrEqual(many.escalations);
		for (const [name, count] of Object.entries(rest))
			expect(count, name).toBeLessThanOrEqual(3);
		expect(many.store).toBeLessThan(few.store * 1.1);
	}, 120_000);
});
