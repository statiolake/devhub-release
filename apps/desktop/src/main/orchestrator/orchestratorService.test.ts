import { workspaceRoot } from "../../model/location.js";
import { anAgentId } from "../../model/ids.testKit.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { knownItem, pullState } from "../../model/github.testKit.js";
import type { KnownItem } from "../../model/github.js";
import { taskId, type TaskId } from "../../model/orchestrationIds.js";
import { agentTask } from "../../model/boardReading.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { taskRef } from "../../model/plan.js";
import type { StartCommand } from "../cli/tell/call.js";
import { escalationState } from "../../model/escalations.js";
import { OBSERVED_KINDS } from "../../model/row.js";
import {
	newAgent,
	noticesOf,
	forMemberOf,
	commentOn,
	readBack,
	filed,
	ISSUE1,
	ORCH,
	WORKER,
	OTHER,
	ISSUE_URL,
	closeInStore,
	withPulls,
	world,
	issue,
	REC,
	BODY,
	troubles,
	settle,
	forkWorld,
	nags,
	tick,
	startFailedOf,
} from "./orchestratorWorld.testKit.js";

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	it("never raises a task nothing moves as a trouble: the loop's own turns are not filtered", async () => {
		// `[orchestrator] events` filters the leader's lines, never the loop.
		const run = world({ events: ["*", "!gate.check"] });
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		await tick();
		expect(troubles(run)).toHaveLength(0);
		expect(run.to).toContainEqual({
			agent: WORKER,
			text: expect.stringContaining("%1: 作業が止まっています"),
		});
		expect(run.service.states.all().get(task.id)?.kind).toBe("processing");
	});

	const START = (prompt: string): StartCommand => ({
		command: {
			verb: "agent-new",
			workspace: "w",
			profile: "claude",
			managed: true,
			task: taskId(2),
			prompt,
		},
		caller: { agentId: ORCH, workspaceId: "w", machine: THIS_MACHINE },
		asker: "leader",
	});

	it("does not raise a start that failed to launch as a DevHub bug: counted on its task, a notice start_failed to the leader", async () => {
		const run = world({
			maxRunning: 1,
			runStart: () => Promise.reject(new Error("no such profile")),
		});
		const one = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(one.id, [WORKER], "primary");
		const two = run.service.tasks.newTask({ title: "次" });
		run.status(WORKER, "working");
		run.service.memberWords.runBackground(two.id, START("次をやる"));
		// Accepted, the slot full: 処理中 all the same.
		expect(run.service.states.all().get(two.id)?.kind).toBe("processing");
		closeInStore(run, one.id, "済み");
		await settle();
		expect(troubles(run)).toEqual([]);
		expect(startFailedOf(run, two.id)).toMatchObject({
			text: expect.stringContaining("no such profile") as string,
			count: 1,
		});
		// The notice `start_failed`: a leader turn about the task, never
		// the person's board.
		run.later(61_000);
		expect(noticesOf(run, two.id).map((one) => one.kind)).toContain(
			"start_failed",
		);
		expect(run.service.escalations.all()).toEqual([]);
		run.service.memberWords.runBackground(two.id, START("もう一度"));
		await settle();
		expect(startFailedOf(run, two.id)).toMatchObject({
			count: 2,
		});
		expect(troubles(run)).toEqual([]);
	});

	it("sends a runnable task back for assignment when its last agent disappears", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行の続き" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.agents.splice(
			run.agents.findIndex((agent) => agent.id === WORKER),
			1,
		);
		run.service.observe();
		await tick();
		expect(run.sent.join("\n")).toMatch(
			/\[task\.notice\] %1「移行の続き」[\s\S]*start_member/u,
		);
		// The fact, with the one next step: its agents to choose among.
		expect(run.sent.join("\n")).toContain("%1 に動ける主担当がいません");
		expect(run.sent.join("\n")).toContain("task primary 1 <agent>");
	});

	it("hands a task with no member to the leader, not to the person as a trouble", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.observe();
		expect(run.service.states.all().get(task.id)?.kind).toBe("checking");
		expect(run.sent.join("\n")).toContain("主担当がいません");
		// No agent at all: start its primary.
		expect(run.sent.join("\n")).toContain("agent new --task 1 --primary");
		expect(troubles(run)).toEqual([]);
		expect(run.service.troubles.all()).toEqual([]);
	});

	it("tells the member a task's event once, after the person's direct talk with it, not twice in it", async () => {
		const { run, started, ends } = forkWorld();
		const PR = "https://github.com/acme/app/pull/42";
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const pull = (unresolved: number, head: string) => {
			run.invariant.items = [
				issue({ ...knownItem(ISSUE1) }),
				knownItem(PR, {
					title: "決済",
					assignedToMe: true,
					pull: pullState({
						unresolved,
						awaiting: unresolved,
						checks: "passing",
						head,
						additions: 1,
						deletions: 1,
					}),
				}),
			];
		};
		run.status(WORKER, "working");
		const aboutIt = () =>
			run.to
				.filter(
					(one) =>
						one.agent === WORKER &&
						one.text.includes("返信待ちのレビュースレッド"),
				)
				.map((one) => one.text);
		run.service.directTalk.setDirectTalk(WORKER, true);
		run.status(WORKER, "idle");
		// While they talk: the state, then a real change of it (a new head).
		pull(2, "aaaaaaa");
		run.later(61_000);
		await settle();
		pull(3, "bbbbbbb");
		run.later(61_000);
		await settle();
		expect(aboutIt()).toEqual([]);
		// The talk over: said once, as it stands now.
		run.service.directTalk.setDirectTalk(WORKER, false);
		run.later(1_000);
		await settle();
		const forksDone = async () => {
			for (const id of [...started]) {
				run.status(id, "working");
				run.status(id, "idle");
				ends.get(id)?.("済み");
			}
			await settle();
		};
		await forksDone();
		// Its turn on DevHub's word that the talk ended (the handover held
		// until it is seen at work), then the leader's catch-up (direct_talk),
		// then the events: nothing is told while anyone works on the task.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.later(1_000);
		await settle();
		expect(aboutIt()).toEqual([]);
		await forksDone();
		run.later(1_000);
		await settle();
		const said = aboutIt();
		expect(said).toHaveLength(1);
		// As it stands now: the threads as last read.
		expect(said[0]).toContain("返信待ちのレビュースレッドが 3 件");
	});

	it("raises nothing on an ordinary run: work, a question answered, the mode switched", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		const q = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		await run.service.answers.give(q.id, "はい");
		run.service.modes.setMode("saving");
		run.service.modes.setMode("off");
		run.service.modes.setMode("full");
		run.later(60_000);
		expect(troubles(run)).toEqual([]);
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	it("reads the roster as often for many tasks at work as for a few: it is the whole model's, made each time", () => {
		const reads = (tasks: number) => {
			const run = world();
			for (let n = 0; n < tasks; n += 1) {
				const id = `aaaa${String(n).padStart(4, "0")}-0000-4000-8000-000000000000`;
				run.agents.push({
					...run.agents[0]!,
					id: anAgentId(id),
					status: "working",
				});
				run.invariant.managed.add(id);
				const task = run.service.tasks.newTask({ title: `課題 ${String(n)}` });
				run.service.tasks.bindTask(task.id, [anAgentId(id)], "primary");
			}
			run.service.observe();
			const read = vi.spyOn(run.agents, "map");
			run.service.observe();
			return read.mock.calls.length;
		};
		expect(reads(8)).toBe(reads(2));
	});

	it("a gate exempts only from nagging: the gated task's events still go to its member, saying first that it is not its turn yet", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const OTHER = "https://github.com/acme/app/pull/77";
		// In a lane its workflow waits in: what a gate may stand before.
		const blocked = [{ ref: "acme/7", lane: "Blocked" }];
		const theIssue = issue({
			...knownItem(ISSUE1),
			title: "API整理",
			boards: blocked,
		});
		const run = world({
			items: [theIssue],
			blockingLanes: ["Blocked"],
		});
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.gates.newGate({
			conditions: [{ kind: "changed", item: OTHER }],
			by: { kind: "party", name: "human: review" },
			before: [taskRef(task.id)],
		});
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.invariant.items = [
			theIssue,
			knownItem(PR, {
				title: "決済",
				assignedToMe: true,
				boards: blocked,
				pull: pullState({ awaiting: 0, checks: "failing", head: "abc1234" }),
			}),
		];
		run.status(WORKER, "idle");
		await settle();
		const ci = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("CI が失敗しています"),
		);
		expect(ci).toHaveLength(1);
		expect(ci[0]!.text).toContain("(待機中: ");
		// That waiting needs no escalation is the member's skill.
		expect(ci[0]!.text).not.toContain("エスカレーション");
		expect(nags(run)).toEqual([]);
	});

	it("after a restart, nothing is said twice: an observation delivered to the member is not delivered again; more of it waits for it", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const pr = (
			unresolved: number,
			checks: "failing" | "passing" = "failing",
		): KnownItem =>
			knownItem(PR, {
				title: "決済",
				assignedToMe: true,
				pull: pullState({
					unresolved,
					awaiting: unresolved,
					checks,
					head: "abc1234",
				}),
			});
		const items = (
			unresolved: number,
			checks: "failing" | "passing" = "failing",
		): KnownItem[] => [
			issue({ ...knownItem(ISSUE1), title: "API整理" }),
			pr(unresolved, checks),
		];
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.invariant.items = items(2);
		run.status(WORKER, "idle");
		await settle();
		const told = (one: ReturnType<typeof world>, words: string) =>
			one.to.filter((to) => to.agent === WORKER && to.text.includes(words));
		expect(told(run, "CI が失敗しています")).toHaveLength(1);
		// One event at a time: the CI told, the threads wait their turn.
		const observed = (one: ReturnType<typeof world>) =>
			forMemberOf(one, task.id)
				.filter((row) => OBSERVED_KINDS.has(row.kind))
				.sort((x, y) => x.kind.localeCompare(y.kind));
		expect(
			observed(run).map((one) => [one.kind, one.rungs?.length ?? 0]),
		).toEqual([
			["ci_failing", 1],
			["review_comments", 0],
		]);
		// More unresolved threads than recorded, with no restart: news, said
		// (the CI passing, so the threads are the event in flight).
		const fresh = world({ items: [] });
		withPulls(
			fresh,
			fresh.service.tasks.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		fresh.service.tasks.bindTask(task.id, [WORKER], "primary");
		fresh.status(WORKER, "working");
		fresh.invariant.items = items(2, "passing");
		fresh.status(WORKER, "idle");
		await settle();
		expect(told(fresh, "返信待ちのレビュースレッドが 2 件")).toHaveLength(1);
		fresh.status(WORKER, "working");
		fresh.invariant.items = items(3, "passing");
		fresh.status(WORKER, "idle");
		await settle();
		expect(told(fresh, "返信待ちのレビュースレッドが 3 件")).toHaveLength(1);
		expect(told(fresh, "CI が失敗しています")).toEqual([]);
		// DevHub restarts on the store as saved, the same facts read.
		const again = world({
			items: items(2),
			store: readBack(run),
			start: run.clock.now,
		});
		again.status(WORKER, "idle");
		for (let pass = 0; pass < 3; pass++) {
			again.later(61_000);
			await settle();
		}
		expect(told(again, "CI が失敗しています")).toEqual([]);
		// More unresolved threads than recorded: news, waiting for the member.
		again.invariant.items = items(3);
		again.later(61_000);
		await settle();
		expect(
			observed(again).map((one) => [
				one.kind,
				one.count,
				one.rungs?.length ?? 0,
			]),
		).toEqual([
			["ci_failing", undefined, 1],
			["review_comments", 3, 0],
		]);
	});

	it("an escalation open holds the task's events: a CI failure is not delivered to its member while it is open, and is once it is answered and nobody works on the task", async () => {
		const PR = "https://github.com/acme/app/pull/42";
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "idle");
		await tick();
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "方式を決める",
			markdown: BODY,
		});
		await tick();
		expect(filed(run.service, task.id)).toBe("answer");
		run.invariant.items = [
			issue({ ...knownItem(ISSUE1), title: "API整理" }),
			knownItem(PR, {
				title: "決済",
				assignedToMe: true,
				pull: pullState({ awaiting: 0, checks: "failing", head: "abc1234" }),
			}),
		];
		run.service.observe();
		await settle();
		const ci = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("CI が失敗しています"),
			);
		// Open: the person decides first; nothing reaches the member.
		expect(ci()).toEqual([]);
		run.later(61_000);
		await settle();
		run.later(20 * 60_000);
		await settle();
		expect(ci()).toEqual([]);
		expect(nags(run)).toEqual([]);
		expect(
			forMemberOf(run, task.id)
				.filter((one) => one.kind === "ci_failing")
				.map((one) => one.rungs),
		).toEqual([undefined]);
		// Answered: the leader's turn on the answer is work on the task; once
		// it is over, the event goes, once.
		await run.service.answers.give(asked.id, "その方式で進めて");
		await tick();
		expect(ci()).toEqual([]);
		run.routerDone();
		await settle();
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
		run.status(WORKER, "working");
		await tick();
		run.status(WORKER, "idle");
		await tick();
		run.later(61_000);
		await settle();
		expect(ci()).toHaveLength(1);
	});

	it("says a start waiting on the person's trust answer on its task, with the folder", () => {
		let waiting: ReturnType<OrchestratorServicePorts["startsAwaitingTrust"]> =
			[];
		const run = world({ startsAwaitingTrust: () => waiting });
		const task = run.service.tasks.newTask({ title: "掃除" });
		const other = run.service.tasks.newTask({ title: "別" });
		const wire = (id: TaskId) =>
			run.service.board.taskWire(run.store.task(id)!);
		expect(wire(task.id).trustWait).toBeUndefined();
		waiting = [
			{ task: task.id, workspace: { root: workspaceRoot("/w/alpha") } },
			{ task: undefined, workspace: { root: workspaceRoot("/w/beta") } },
		];
		expect(wire(task.id).trustWait).toBe("/w/alpha");
		expect(wire(other.id).trustWait).toBeUndefined();
		waiting = [];
		expect(wire(task.id).trustWait).toBeUndefined();
	});

	it("no_progress waiting for a slot gives way to an observed event for the member: the event goes, one at a time, no_progress last (F15)", async () => {
		const run = world({
			maxRunning: 1,
			items: [issue({ ...knownItem(ISSUE1) })],
		});
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		await tick();
		const task = run.service.tasks.newTask({ title: "止まる", issue: ISSUE1 });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		await settle();
		expect(nags(run)).toEqual([]);
		// A comment arrives while no_progress waits behind the limit.
		commentOn(run, ISSUE1);
		run.status(OTHER, "idle");
		await settle();
		// The other task's run holds the one slot until its agent's facts
		// read it (`handover.ts`); the pass after frees it.
		run.later(1_000);
		await settle();
		expect(nags(run)).toEqual([]);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER &&
					// Said by where it is (event_comment).
					one.text.includes(`${ISSUE1}#issuecomment-1`),
			),
		).toHaveLength(1);
		expect(
			forMemberOf(run, task.id)
				.filter((one) => one.kind === "no_progress")
				.map((one) => one.rungs),
		).toEqual([undefined]);
		// Decided while the slot was full, judged again when it went.
		expect(
			run.logs.some((line) =>
				line.includes("dropped: its event is no longer the one in flight"),
			),
		).toBe(true);
	});

	it("reads the same whether the members' slots are free or full: a start accepted is 処理中, and starts once a slot frees", async () => {
		const states = async (limit: number) => {
			const started: number[] = [];
			const run = world({
				maxRunning: limit,
				runStart: (id) => {
					started.push(id);
					return Promise.resolve("started");
				},
			});
			const busy = run.service.tasks.newTask({ title: "動いている" });
			run.service.tasks.bindTask(busy.id, [OTHER], "primary");
			run.status(OTHER, "working");
			const task = run.service.tasks.newTask({ title: "次" });
			run.service.memberWords.runBackground(task.id, newAgent(task.id));
			const seen = run.service.board.taskWire(run.store.task(task.id)!);
			await settle();
			const before = [...started];
			closeInStore(run, busy.id, "済み");
			run.service.observe();
			await settle();
			return {
				state: seen.state,
				before,
				after: started,
			};
		};
		const free = await states(5);
		const full = await states(1);
		expect(full.state).toEqual(free.state);
		expect(free.state).toEqual({ kind: "processing" });
		// Only when differs: at once with a slot free, once one frees.
		expect(free.before).toEqual([2]);
		expect(full.before).toEqual([]);
		expect(full.after).toEqual([2]);
	});

	it("marks on the wire which tasks 処理中 are held for a slot (queued) and which run, as max_running counts them: the state stays 処理中", async () => {
		const started: number[] = [];
		const run = world({
			maxRunning: 1,
			runStart: (id) => {
				started.push(id);
				return Promise.resolve("started");
			},
		});
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const next = run.service.tasks.newTask({ title: "次" });
		run.service.tasks.bindTask(next.id, [WORKER], "primary");
		run.service.memberWords.runBackground(next.id, newAgent(next.id));
		await settle();
		const wire = () => run.service.board.wire();
		const of = (id: number) =>
			tasksIn(wire(), "moving").find((one) => one.id === id);
		// Both 処理中; only the one waiting for the slot is marked.
		expect(of(busy.id)?.state.kind).toBe("processing");
		expect(of(next.id)?.state.kind).toBe("processing");
		expect(of(busy.id)?.queued).toBeUndefined();
		expect(of(next.id)?.queued).toBe(true);
		expect(started).toEqual([]);
		// The agent's row says it too, from the same fact.
		expect(agentTask(wire(), WORKER)).toMatchObject({
			id: next.id,
			state: { kind: "processing" },
			queued: true,
		});
		expect(agentTask(wire(), OTHER)?.id).toBe(busy.id);
		expect(agentTask(wire(), OTHER)?.queued).toBeUndefined();
		// The slot frees: it starts, and is marked no more.
		closeInStore(run, busy.id, "済み");
		run.service.observe();
		await settle();
		expect(started).toEqual([next.id]);
		expect(of(next.id)?.queued).toBeUndefined();
		expect(agentTask(wire(), WORKER)?.queued).toBeUndefined();
	});

	it("marks a start held in off (two slots, both taken) as queued, and none that runs", async () => {
		const run = world({
			mode: "off",
			runStart: () => Promise.resolve("started"),
		});
		const one = run.service.tasks.newTask({ title: "一" });
		run.service.tasks.bindTask(one.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const two = run.service.tasks.newTask({ title: "二" });
		run.service.tasks.bindTask(two.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const held = run.service.tasks.newTask({ title: "三" });
		run.service.memberWords.runBackground(held.id, newAgent(held.id));
		await settle();
		const board = run.service.board.wire();
		expect(
			tasksIn(board, "moving").map((task) => [
				task.id,
				task.state,
				task.queued,
			]),
		).toEqual([
			[one.id, { kind: "processing" }, undefined],
			[two.id, { kind: "processing" }, undefined],
			[held.id, { kind: "processing" }, true],
		]);
		// Counted as before: the two running, the third accepted.
		expect(board.plan.run?.running).toEqual([one.id, two.id]);
		expect(board.plan.run?.accepted).toEqual([held.id]);
	});

	it("drops a task whose Issue is in a workflow state marked drop, only on facts read", async () => {
		const workflows = {
			"acme/7": [
				{
					name: "着手前・担当外",
					work: "paused" as const,
					drop: true as const,
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: false },
						{ fact: "issue.lane" as const, equals: "Todo" },
					],
				},
				{
					name: "レビュー中・担当外",
					work: "paused" as const,
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: false },
						{ fact: "issue.lane" as const, equals: "Review" },
					],
				},
				{
					name: "ready",
					work: "active" as const,
					primary_entry_point: true as const,
					entry: { lane: "Todo", assign_to_me: true as const },
					when: [
						{ fact: "issue.state" as const, equals: "open" },
						{ fact: "issue.assigned_to_me" as const, equals: true },
					],
				},
			],
		};
		const finished: number[] = [];
		const run = world({
			items: [],
			workflows,
			finishTaskWork: (task) => {
				finished.push(task.id);
				return Promise.resolve(["片付けた"]);
			},
		});
		const unassigned = issue({ assignedToMe: false, assignees: [] });
		const reviewing = issue({
			...knownItem("https://github.com/acme/app/issues/9"),
			title: "レビュー",
			assignedToMe: false,
			boards: [{ ref: "acme/7", lane: "Review" }],
		});
		const unread = "https://github.com/acme/app/issues/77";
		const drop = run.service.tasks.newTask({
			title: "担当外",
			issue: ISSUE_URL,
		});
		const keep = run.service.tasks.newTask({
			title: "レビュー中",
			issue: "https://github.com/acme/app/issues/9",
		});
		const notRead = run.service.tasks.newTask({ title: "未読", issue: unread });
		run.invariant.items = [unassigned, reviewing];
		run.later(1_000);
		await settle();
		await settle();
		expect(run.store.task(drop.id)).toBeUndefined();
		expect(finished).toEqual([drop.id]);
		expect(run.store.task(keep.id)).toBeDefined();
		expect(run.store.task(notRead.id)).toBeDefined();
		// Logged; the main leader is not told (only the master's answers
		// reach it).
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH && one.text.includes(`%${String(drop.id)}「`),
			),
		).toEqual([]);
		expect(run.logs.some((line) => line.startsWith("[task.drop]"))).toBe(true);
	});

	it("says a new conversation comment on the task's Issue to its member, but not the first reading nor DevHub's own", async () => {
		const run = world({ items: [] });
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const commented = (count: number, _body: string, devhub = false) => {
			run.invariant.items = [
				issue({
					comments: {
						count,
						last: {
							url: `${ISSUE_URL}#issuecomment-${String(count)}`,
							author: "carol",
							devhub,
							mine: false,
						},
					},
				}),
			];
			run.later(61_000);
		};
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("のコメントがあります"),
			);
		commented(3, "古いコメント");
		commented(4, "[devhub] 進捗を書いた", true);
		commented(5, "ここは仕様が違うのでは?");
		run.status(WORKER, "idle");
		await settle();
		// One message: the new comment only — the first reading is the
		// baseline, and DevHub's own moved it silently. It says where, not
		// the words: the member reads them to answer.
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain(`${ISSUE_URL}#issuecomment-5 に carol`);
		expect(told()[0]!.text).not.toContain("ここは仕様が違うのでは?");
		expect(told()[0]!.text).not.toContain("issuecomment-3");
		expect(told()[0]!.text).not.toContain("issuecomment-4");
	});

	// A comment by the viewer (the person, or an agent with their token:
	// GitHub tells them apart by nothing) is said to nobody: told, it would
	// set the member running and withdraw the shown escalation, raised
	// again. Nor is it carried as the master's words: an agent's own gh
	// comment would come back to it as the master's. Another's comment
	// waits while the escalation is open, as ever.
	it("says the viewer's own comment on the task's Issue to nobody, never as the master's words, keeping the shown escalation; another's waits while the escalation is open", async () => {
		const run = world({ items: [] });
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const commented = (count: number, author: string, _body: string) => {
			run.invariant.items = [
				issue({
					comments: {
						count,
						last: {
							url: `${ISSUE_URL}#issuecomment-${String(count)}`,
							author,
							devhub: false,
							mine: author === "me",
						},
					},
				}),
			];
			run.later(61_000);
		};
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("のコメントがあります"),
			);
		const fromMaster = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("マスターが "),
			);
		commented(3, "carol", "古いコメント");
		const one = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		run.routerDone();
		await settle();
		const state = () => escalationState(run.service.escalations.byId(one.id)!);
		expect(state()).toBe("open");
		commented(4, "me", "メモ: 先に API を見る");
		await settle();
		expect(fromMaster()).toEqual([]);
		expect(told()).toEqual([]);
		expect(state()).toBe("open");
		// Another's comment waits while it is open.
		commented(5, "carol", "ここは仕様が違うのでは?");
		await settle();
		expect(told()).toEqual([]);
		expect(state()).toBe("open");
		// The member's own run withdraws it, as ever.
		run.status(WORKER, "working");
		run.later(1_000);
		await settle();
		expect(state()).toBe("withdrawn");
	});
});
