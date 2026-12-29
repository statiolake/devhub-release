/**
 * The plan review (`planReview.ts`): every `state_resend` (30m) while a
 * task is open, counted from the last review — kept across launches — or
 * the orchestrator's start, a fork of its own that holds nothing back; the
 * external gates' checks (`gate.check`), due together on the wall clock's
 * slots and asked as one; and the person's requests (the board's +, which
 * make tasks).
 */

import { nextMoment } from "../../model/waiting.testKit.js";
import { HandClock } from "../../model/clock.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { taskId, gateId } from "../../model/orchestrationIds.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { serviceWith } from "./servicePorts.testKit.js";
import { describe, expect, it } from "vitest";
import { taskRef } from "../../model/plan.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";
import { TaskStore } from "./taskStore.js";
import { PLAN_REVIEW_EVERY_MS } from "../../model/orchestratorModes.js";
import { nextReviewAt } from "./planReview.js";
import { forkSubjects } from "./forkDelivery.js";
import {
	noticesOf,
	readBack,
	ORCH,
	WORKER,
	OTHER,
	world,
	ISSUE_9_ELSEWHERE,
	H,
	MIN,
} from "./orchestratorWorld.testKit.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("the plan review's schedule", () => {
	it("is every 30 minutes, now when never anchored, never while off", () => {
		expect(PLAN_REVIEW_EVERY_MS).toBe(30 * MINUTE);
		expect(nextReviewAt("full", 1000, 30 * MINUTE, 5000)).toBe(
			1000 + 30 * MINUTE,
		);
		expect(nextReviewAt("saving", 1000, 30 * MINUTE, 5000)).toBe(
			1000 + 30 * MINUTE,
		);
		expect(nextReviewAt("full", undefined, 30 * MINUTE, 5000)).toBe(5000);
		expect(nextReviewAt("off", 1000, 30 * MINUTE, 5000)).toBeUndefined();
		expect(nextReviewAt("full", 1000, undefined, 5000)).toBeUndefined();
	});

	function service(
		mode: "full" | "saving" | "off" = "full",
		options: {
			readonly store?: TaskStore;
			readonly review?: string;
			readonly assign?: boolean;
			readonly task?: boolean;
		} = {},
	) {
		const clock = new HandClock(1_000_000);
		const sent: string[] = [];
		const store = options.store ?? TaskStore.inMemory();
		const run = serviceWith(clock, {
			store,
			agents: () => [
				{
					id: anAgentId("orch"),
					name: "orchestrator",
					workspaceId: aWorkspaceId("w"),
					// At rest, taking what it is sent at once: each turn it
					// carries is over at the next reading, so one review never
					// waits behind the last (one turn per subject).
					status: "idle",
					close: "idle",
					presentation: "gui",
				},
			],
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				...(options.review === undefined
					? {}
					: { state_resend: options.review }),
			}),
			deliver: (_agent, text) => {
				sent.push(text);
				return { kind: "written", written: 0 };
			},
			publish: () => undefined,
			mode,
		});
		if (options.assign !== false) run.leaderTurns.assign(anAgentId("orch"));
		else store.setOrchestrator(anAgentId("orch"));
		if (options.task !== false && store.tasks().length === 0)
			run.tasks.newTask({
				title: "API",
				deadline: clock.now() + 30 * 24 * HOUR,
			});
		run.observe();
		sent.length = 0;
		// In one step, not a sweep for each 30 s of it: a review due on the
		// way goes at its end all the same.
		const later = (ms: number) => {
			clock.leap(ms);
			run.observe();
		};
		const reviews = () =>
			sent.filter((text) => text.includes("[timer.review_plan]"));
		return { run, sent, clock, later, reviews, store };
	}

	it("asks every half hour while a task is open, in full and saving alike", () => {
		for (const [mode, every] of [
			["full", 30 * MINUTE],
			["saving", 30 * MINUTE],
		] as const) {
			const { run, later, reviews, clock } = service(mode);
			expect(run.reviews.nextReviewAt).toBe(clock.now() + every);
			later(every - 1);
			expect(reviews()).toHaveLength(0);
			later(1);
			expect(reviews()).toHaveLength(1);
			// Kept once its turn is over (the next reading): its time, when
			// it was asked.
			expect(run.reviews.lastReviewAt).toBeUndefined();
			later(0);
			expect(run.reviews.lastReviewAt).toBe(clock.now());
			// Nothing moved since: the next ones are skipped.
			for (let step = 0; step < 3; step++) later(every);
			expect(reviews()).toHaveLength(1);
			// Something moves each time: each goes.
			for (let step = 0; step < 4; step++) {
				run.tasks.newTask({
					title: `T${String(step)}`,
					deadline: clock.now() + 30 * 24 * HOUR,
				});
				later(every);
			}
			expect(reviews().length).toBeGreaterThanOrEqual(4);
		}
	});

	it("sends nothing with no open task: the time passes, and none goes", () => {
		const { run, later, reviews } = service("full", { task: false });
		for (let step = 0; step < 6; step++) later(30 * MINUTE);
		expect(reviews()).toHaveLength(0);
		// A task made: the next review asks.
		run.tasks.newTask({ title: "UI" });
		later(30 * MINUTE);
		expect(reviews()).toHaveLength(1);
	});

	it("says explicitly to re-plan, and to say what changed or why nothing did", () => {
		const { later, reviews } = service("full");
		later(30 * MINUTE);
		const [head, facts] = reviews()[0]!.split("\n");
		expect(head).toContain("計画を見直してください (開いているタスク 1 件)");
		expect(head).toContain("最後に「計画: …」と優先度順を書く");
		expect(facts).toBe("前回から: 前回の見直しがない (起動後の最初)");
		// The procedure is the charter's (12), never restated in the line.
		expect(head).not.toContain("task priority set");
	});

	it("counts across launches from the last review, kept in the tasks file", () => {
		const first = service("full");
		first.later(30 * MINUTE);
		expect(first.reviews()).toHaveLength(1);
		// Its turn over (the next reading): its time kept.
		first.later(0);
		const reviewedAt = first.store.reviewedAt;
		expect(reviewedAt).toBe(first.clock.now());
		// The next launch, an orchestrator restored (no init): not due again
		// until an interval after the last review.
		const second = service("full", { store: first.store, assign: false });
		second.clock.jump(reviewedAt! + 10 * MINUTE - second.clock.now());
		second.later(0);
		expect(second.reviews()).toHaveLength(0);
		expect(second.run.reviews.nextReviewAt).toBe(reviewedAt! + 30 * MINUTE);
		second.later(20 * MINUTE);
		expect(second.reviews()).toHaveLength(1);
	});

	it("goes once, on turning on, for an orchestrator restored that was never reviewed", () => {
		const { later, reviews, run } = service("off", { assign: false });
		later(HOUR);
		expect(reviews()).toHaveLength(0);
		expect(run.reviews.nextReviewAt).toBeUndefined();
		run.modes.setMode("full");
		later(0);
		expect(reviews()).toHaveLength(1);
		later(10 * MINUTE);
		expect(reviews()).toHaveLength(1);
	});

	it("asks for none while off, and one that came due goes when it turns on", () => {
		const { run, later, reviews } = service("off");
		expect(run.reviews.nextReviewAt).toBeUndefined();
		later(30 * HOUR);
		expect(reviews()).toHaveLength(0);
		run.modes.setMode("full");
		later(0);
		expect(reviews()).toHaveLength(1);
	});

	it("does not block the rest: a fork of its own on its own subject", () => {
		expect([
			...forkSubjects([{ type: "timer.review_plan", open: 3, changed: [] }]),
		]).toEqual(["plan review"]);
	});
});

describe("external gates: gate.check", () => {
	it.each(["full", "saving"] as const)(
		"asks the gates due together in one event, a line each, again every interval while unanswered, re-armed by an answer (%s: the same timing)",
		(mode) => {
			const clock = new HandClock(0);
			const sent: string[] = [];
			const run = serviceWith(clock, {
				store: TaskStore.inMemory(),
				agents: () => [
					{
						id: anAgentId("orch"),
						name: "orchestrator",
						workspaceId: aWorkspaceId("w"),
						status: "idle",
						close: "idle",
						presentation: "gui",
					},
				],
				settings: () => ({
					...DEFAULT_ORCHESTRATOR,
					event_prompt: "{EVENT}",
					events: ["*", "!timer.*", "!task.*"],
				}),
				invariant: () => ({ items: [] }),
				deliver: (_agent, text) => {
					sent.push(text);
					return { kind: "written", written: 0 };
				},
				publish: () => undefined,
				mode,
			});
			run.leaderTurns.assign(anAgentId("orch"));
			run.tasks.newTask({ title: "リリース" });
			const external = (what: string, by: string) =>
				run.gates.newGate({
					conditions: [{ kind: "external", what }],
					by: { kind: "party", name: by },
					before: [taskRef(taskId(1))],
					expectMs: 30 * 24 * HOUR,
				});
			// Armed at 0 and at 12 minutes: both fall due in the 30-minute slot.
			external("Bob の承認", "human: Bob");
			clock.jump(12 * MINUTE - clock.now());
			external("法務の OK", "human: legal");
			const later = (ms: number) => {
				clock.advance(ms);
				run.observe();
			};
			const checks = () => sent.filter((text) => text.includes("[gate.check]"));
			later(17 * MINUTE);
			expect(checks()).toHaveLength(0);
			later(MINUTE + 1_000);
			expect(checks()).toHaveLength(1);
			const lines = checks()[0]!.split("\n");
			expect(lines[0]).toMatch(
				/^\[gate\.check\] — 各ゲートが満たされたか確かめ、task gate pass G --note "…" か task gate wait G --note "…" で答えてください。$/u,
			);
			expect(lines.slice(1)).toEqual([
				expect.stringMatching(
					/^ {2}gate=1 「Bob の承認」; 満たすのは human: Bob — 待っているもの: %1$/u,
				),
				expect.stringMatching(
					/^ {2}gate=2 「法務の OK」; 満たすのは human: legal — /u,
				),
			]);
			// gate 1 answered "still not": re-armed to its next slot (60m);
			// gate 2 left unanswered: it stays due, and both go in the next one.
			run.gates.waitGate(gateId(1), "Slack を確認: まだ");
			later(15 * MINUTE);
			expect(checks()).toHaveLength(1);
			later(15 * MINUTE);
			expect(checks()).toHaveLength(2);
			expect(checks()[1]).toContain("gate=1 「Bob の承認」");
			expect(checks()[1]).toContain("「Slack を確認: まだ」");
			expect(checks()[1]).toContain("gate=2 「法務の OK」");
			// gate 2, never answered, has no last check to show.
			expect(checks()[1]).toMatch(
				/gate=2 「法務の OK」; 満たすのは human: legal — 待っているもの: %\d+$/mu,
			);
			// Both answered: nothing more is asked.
			run.gates.passGate(gateId(2), "法務から OK");
			run.gates.waitGate(gateId(1), "まだ");
			const count = checks().length;
			later(20 * MINUTE);
			expect(checks()).toHaveLength(count);
		},
	);
});

describe("the person's requests", () => {
	function service(mode: "full" | "off") {
		const sent: string[] = [];
		const store = TaskStore.inMemory();
		const run = serviceWith(new HandClock(1_000_000), {
			store,
			agents: () => [
				{
					id: anAgentId("orch"),
					name: "orchestrator",
					workspaceId: aWorkspaceId("w"),
					status: "idle",
					close: "idle",
					presentation: "gui",
				},
			],
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			deliver: (_agent, text) => {
				sent.push(text);
				return { kind: "written", written: 0 };
			},
			publish: () => undefined,
			now: () => 5_000,
			mode,
		});
		run.leaderTurns.assign(anAgentId("orch"));
		sent.length = 0;
		return { run, store, sent };
	}

	it("is a task on the board at once (runnable: nothing is before it), and goes as the person's own message", () => {
		const { run, sent } = service("full");
		const made = run.leaderTurns.request(
			"請求書 CSV の文字化けを直す\n\n取引先から報告あり",
		);
		expect(sent).toEqual([
			`%${String(made.id)} マスターからの依頼 (タスクを作成済み):\n請求書 CSV の文字化けを直す\n\n取引先から報告あり`,
		]);
		// Taken (`sentAt`) once the turn that carried it is over: here the
		// main leader's, over at the next reading.
		expect(
			tasksIn(run.board.wire(), "moving")[0]?.request?.sentAt,
		).toBeUndefined();
		run.observe();
		expect(tasksIn(run.board.wire(), "moving")).toEqual([
			expect.objectContaining({
				id: made.id,
				title: "請求書 CSV の文字化けを直す",
				request: {
					text: "請求書 CSV の文字化けを直す\n\n取引先から報告あり",
					at: 5_000,
					sentAt: 5_000,
				},
			}),
		]);
	});

	it("goes at once while off too: the person asked", () => {
		const { run, store, sent } = service("off");
		run.leaderTurns.request("ログを調べる");
		expect(sent.some((text) => text.includes("ログを調べる"))).toBe(true);
		const made = tasksIn(run.board.wire(), "moving")[0]!;
		run.observe();
		expect(store.task(made.id)?.request?.sentAt).toBe(5_000);
	});

	it("sent with no orchestrator running, waits for one, and goes once it starts", () => {
		const sent: string[] = [];
		let assigned = false;
		const run = serviceWith(new HandClock(1_000_000), {
			store: TaskStore.inMemory(),
			agents: () =>
				assigned
					? [
							{
								id: anAgentId("orch"),
								name: "orchestrator",
								workspaceId: aWorkspaceId("w"),
								status: "idle",
								close: "idle",
								presentation: "gui",
							},
						]
					: [],
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			deliver: (_agent, text) => {
				sent.push(text);
				return { kind: "written", written: 0 };
			},
			publish: () => undefined,
			now: () => 5_000,
			mode: "full",
		});
		run.leaderTurns.request("まだ誰もいない");
		expect(sent).toHaveLength(0);
		assigned = true;
		run.leaderTurns.assign(anAgentId("orch"));
		// The request's words (a notice about its task names it too).
		const request = () =>
			sent.filter(
				(text) =>
					text.includes("まだ誰もいない") && !text.startsWith("[task.notice]"),
			);
		expect(request()).toHaveLength(1);
		// Seen again on the next projection: not sent twice.
		run.observe();
		expect(request()).toHaveLength(1);
	});
});

describe("the plan: optional deadlines, scope conflicts refused, deadlines at risk, stalled roots, external gates", () => {
	it("makes a task with no deadline and no place: no made-up deadline, no latest finish, no risk", async () => {
		const run = world();
		expect(run.service.tasks.placementProblem({ title: "A" })).toBeUndefined();
		const task = run.service.tasks.newTask({ title: "A" });
		expect(task.deadline).toBeUndefined();
		const wire = run.service.board.taskWire(task).plan;
		expect(wire.deadline).toBeUndefined();
		expect(wire.latestFinish).toBeUndefined();
		expect(wire.risk).toBeUndefined();
		expect(Object.keys(wire)).not.toContain("unplaced");
		// Long past any week: still nothing said about a deadline.
		run.clock.jump(30 * 24 * H);
		expect(run.service.board.taskWire(task).plan.risk).toBeUndefined();
	});

	it("derives a latest finish only from a real deadline, and refuses an unordered scope overlap", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.store.setDeadline(task.id, run.clock.now() + 48 * H, run.clock.now());
		// A task before it gets its latest finish from the deadline after it.
		const before = run.service.tasks.newTask({ title: "前段", before: ["t1"] });
		expect(before.deadline).toBeUndefined();
		expect(run.service.board.taskWire(before).plan.latestFinish?.from).toBe(
			task.id,
		);
		// Two that may run at once on the same paths: refused until ordered.
		run.store.edit(task.id, { scope: ["src/x.ts"] }, run.clock.now());
		expect(
			run.service.tasks.placementProblem({ title: "B", scope: ["src/x.ts"] }),
		).toMatch(/スコープ/u);
		expect(
			run.service.tasks.placementProblem({
				title: "B",
				scope: ["src/x.ts"],
				after: ["t1"],
			}),
		).toBeUndefined();
	});

	it("flags two tasks whose scopes overlap once nothing orders them any more", () => {
		const run = world();
		run.service.tasks.newTask({ title: "A", scope: ["src/x.ts"] });
		run.service.tasks.newTask({
			title: "B",
			scope: ["src/x.ts"],
			after: ["t1"],
		});
		const risks = () =>
			run.store.tasks().map((one) => run.service.board.taskWire(one).plan.risk);
		expect(risks()).toEqual([undefined, undefined]);
		const between = run.service.tasks.newTask({
			title: "統合",
			after: ["t1"],
			before: ["t2"],
		});
		// The edge between them taken off (`task after 2 1 --remove`): the
		// task between still orders them, until it is dropped.
		run.store.editEdges(
			{ add: [], remove: [{ from: "t1", to: "t2" }] },
			run.clock.now(),
		);
		expect(risks()).toEqual([undefined, undefined, undefined]);
		run.store.close(between.id, { how: "外す" }, run.clock.now());
		expect(risks()).toEqual(["scope_conflict", "scope_conflict"]);
	});

	it("gives the person's request no deadline: one is set only when given", async () => {
		const run = world();
		const made = run.service.leaderTurns.request("ログインを直して\n詳しくは…");
		expect(made.deadline).toBeUndefined();
		expect(run.service.board.taskWire(made).plan.latestFinish).toBeUndefined();
		expect(run.service.board.taskWire(made).plan.risk).toBeUndefined();
	});

	it("arms one timer for the moment a deadline falls behind, flags it then, and past it is the graph's flag alone (deadline_passed left the table)", async () => {
		const run = world();
		// A deadline minutes away: the rule is a share of the time, whatever
		// its length, and each 30 seconds passed here is one sweep run. With
		// hours it was 2,500 of them, a second of computing alone and past
		// a test's 5 s on a machine shared with other suites.
		const goal = run.service.tasks.newTask({
			title: "goal",
			deadline: run.clock.now() + 20 * MIN,
		});
		run.service.tasks.bindTask(goal.id, WORKER);
		run.status(WORKER, "working");
		// The leader at its turns throughout: what it is sent is its, never
		// late (a router never seen at work is a DevHub bug).
		run.status(ORCH, "working");
		// One task of one unit: behind once half its time is gone.
		const at = run.service.reviews.planNextAt(run.clock.now())!;
		expect(at - run.clock.now()).toBeGreaterThan(9 * MIN);
		expect(at - run.clock.now()).toBeLessThan(11 * MIN);
		// Nothing is polled: before the moment, nothing; the one timer then.
		run.pass(at - run.clock.now() - 1_000);
		expect(
			run.service.board.taskWire(run.store.task(goal.id)!).plan.risk,
		).toBeUndefined();
		run.pass(1_100);
		// Behind is no line of its own: the graph's flag, and the review's.
		expect(run.service.board.taskWire(run.store.task(goal.id)!).plan.risk).toBe(
			"behind",
		);
		expect(
			run.service.board.needsAction().map((one) => one.kind),
		).not.toContain("behind");
		run.pass(11 * MIN);
		run.status(WORKER, "idle");
		run.later(61_000);
		// Past: the graph's flag alone. `deadline_passed` left the kind
		// table: no row, no notice, nothing on the person's board.
		expect(run.service.board.taskWire(run.store.task(goal.id)!).plan.risk).toBe(
			"overdue",
		);
		expect(run.store.rows().map((one) => one.kind as string)).not.toContain(
			"deadline_passed",
		);
		expect(run.sent.some((text) => text.includes("deadline_passed"))).toBe(
			false,
		);
		expect(
			run.service.escalations.all().filter((one) => one.origin !== "devhub"),
		).toEqual([]);
		// The leader moves the deadline: the flag goes with it.
		run.store.setDeadline(goal.id, run.clock.now() + 10 * MIN, run.clock.now());
		run.later(61_000);
		const moved = run.store.task(goal.id)!.deadline!;
		expect(moved.at).toBeGreaterThan(run.clock.now());
		expect(
			run.service.board.taskWire(run.store.task(goal.id)!).plan.risk,
		).not.toBe("overdue");
	});

	describe("a gate past its expected time (gate_overdue)", () => {
		const setup = (options: { start?: number } = {}) => {
			const run = world({
				items: [ISSUE_9_ELSEWHERE],
				...(options.start === undefined ? {} : { start: options.start }),
			});
			run.service.tasks.newTask({
				title: "top",
				deadline: run.clock.now() + 100 * H,
			});
			run.service.tasks.newTask({ title: "mid", before: ["t1"] });
			run.service.tasks.newTask({ title: "side" });
			const gate = run.service.gates.newGate({
				conditions: [
					{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
				],
				by: { kind: "party", name: "upstream maintainer" },
				before: ["t2", "t3"],
				expectMs: H,
			});
			const rows = () =>
				run.store.rows().filter((one) => one.kind === "gate_overdue");
			const turns = () =>
				run.sent.filter((one) => one.includes("[devhub.gate_overdue]"));
			return { run, gate, rows, turns };
		};

		it("is one row about the gate, its marks the time it was expected by, said by one turn of its own — never its tasks' notice", async () => {
			const { run, gate, rows, turns } = setup();
			// The router at work on something else as the gate goes past.
			run.status(ORCH, "working");
			await nextMoment();
			run.slept(2 * H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			const expectAt = run.service.tasks.plan().expectAt(gate.id)!;
			expect(rows()).toMatchObject([
				{ subject: `gate ${String(gate.id)}`, marks: String(expectAt) },
			]);
			// The deepest stalled gate is nudged, never the waiters; the tasks
			// it holds are named, each once.
			expect(turns()).toHaveLength(1);
			expect(turns()[0]).toMatch(
				/^\[devhub\.gate_overdue\] gate=1 — 予定 .* を過ぎました \(#9 が変わったら; 満たすのは upstream maintainer\)。止めているタスク: %1, %2, %3。満たす者を動かすか/u,
			);
			for (const task of run.store.tasks())
				expect(
					noticesOf(run, task.id).filter((one) => one.kind === "gate_overdue"),
				).toEqual([]);
			expect(run.sent.join("\n")).not.toMatch(
				/\[task\.notice\][^\n]*gate_overdue/u,
			);
			expect(run.service.escalations.all()).toEqual([]);
			// Its rung recorded when its turn is over, then never said again.
			expect(rows()[0]!.rungs).toBeUndefined();
			run.status(ORCH, "idle");
			await nextMoment();
			expect(rows()[0]!.rungs).toMatchObject([{ to: "leader" }]);
			run.later(H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			expect(turns()).toHaveLength(1);
		});

		it("is said again only when its expected time moves; gone with the gate", async () => {
			const { run, gate, rows, turns } = setup();
			run.slept(2 * H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			run.status(ORCH, "working");
			await nextMoment();
			run.status(ORCH, "idle");
			await nextMoment();
			expect(turns()).toHaveLength(1);
			// Its words change with what it holds: the same row, not said again.
			run.service.tasks.newTask({ title: "later", after: ["t3"] });
			run.later(61_000);
			await nextMoment();
			expect(turns()).toHaveLength(1);
			// A new --expect, already past: a new row, said once.
			run.service.gates.editGate(gate.id, {
				expectAt: run.clock.now() - 1_000,
			});
			run.later(61_000);
			await nextMoment();
			expect(rows()).toMatchObject([
				{ marks: String(run.clock.now() - 62_000) },
			]);
			expect(rows()[0]!.rungs).toBeUndefined();
			expect(turns()).toHaveLength(2);
			run.status(ORCH, "working");
			await nextMoment();
			run.status(ORCH, "idle");
			await nextMoment();
			// Removed: the row is gone.
			run.service.gates.removeGate(gate.id);
			run.later(61_000);
			await nextMoment();
			expect(rows()).toEqual([]);
			expect(turns()).toHaveLength(2);
		});

		it("said once, is not said again by a restart, which reads its row back", async () => {
			const { run, rows, turns } = setup();
			run.slept(2 * H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			run.status(ORCH, "working");
			await nextMoment();
			run.status(ORCH, "idle");
			await nextMoment();
			expect(turns()).toHaveLength(1);
			const again = world({
				items: [ISSUE_9_ELSEWHERE],
				store: readBack(run),
				start: run.clock.now(),
			});
			again.later(61_000);
			await nextMoment();
			again.later(61_000);
			await nextMoment();
			expect(
				again.to.filter((one) => one.text.includes("[devhub.gate_overdue]")),
			).toEqual([]);
			expect(
				again.store.rows().filter((one) => one.kind === "gate_overdue"),
			).toMatchObject([{ subject: "gate 1", rungs: [{ to: "leader" }] }]);
			expect(rows()).toHaveLength(1);
		});

		it("an old row about a task it held (before it was the gate's) goes at the first pass, and the gate's own is said once", async () => {
			const { run, rows, turns } = setup();
			run.store.setRows(
				() => false,
				() => [
					{
						subject: "task 2",
						kind: "gate_overdue",
						marks: '[["gate_overdue g1",1]]',
						text: "古い",
						at: run.clock.now(),
						rungs: [{ to: "leader", at: run.clock.now(), text: "古い" }],
					},
				],
			);
			run.slept(2 * H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			expect(rows().map((one) => one.subject)).toEqual(["gate 1"]);
			expect(turns()).toHaveLength(1);
		});

		it("past its time while off, holding a pinned task: said, as the pinned task's own lines are", async () => {
			const { run, turns } = setup();
			run.service.tasks.setPinned(taskId(3), true);
			run.service.modes.setMode("off");
			await nextMoment();
			run.slept(2 * H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			expect(turns()).toHaveLength(1);
		});

		it("past its time while off: said once on", async () => {
			const { run, turns } = setup();
			run.service.modes.setMode("off");
			await nextMoment();
			run.slept(2 * H);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			expect(turns()).toEqual([]);
			run.service.modes.setMode("full");
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			expect(turns()).toHaveLength(1);
		});
	});

	it("asks a gate DevHub cannot check at its slot (gate.check), records an answer and re-arms it; past its expected time still by gate.check, never gate_overdue", async () => {
		const run = world({ items: [ISSUE_9_ELSEWHERE] });
		run.service.tasks.newTask({
			title: "release",
			deadline: run.clock.now() + 100 * H,
		});
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: ["t1"],
			expectMs: 2 * H,
		});
		const wire = () =>
			run.service.board.wire().plan.gates.find((one) => one.id === gate.id)!;
		const slot = (from: number) =>
			Math.ceil((from + 15 * MIN) / (30 * MIN)) * 30 * MIN;
		const due = slot(run.clock.now());
		expect(wire().check).toEqual({ everyMs: 30 * MIN, nextAt: due });
		// One timer for its moment: nothing polls.
		expect(run.service.reviews.planNextAt(run.clock.now())).toBe(due);
		run.later(due - run.clock.now() - 1_000);
		expect(run.sent.join("\n")).not.toContain("[gate.check]");
		run.later(1_000);
		run.later(61_000);
		run.later(61_000);
		expect(run.sent.join("\n")).toMatch(
			/\[gate\.check\] — 各ゲートが満たされたか確かめ、task gate pass G --note "…" か task gate wait G --note "…" で答えてください。\n {2}gate=1 「Bob の承認」; 満たすのは human: Bob — 待っているもの: %1$/mu,
		);
		expect(run.sent.join("\n")).not.toContain("gate_overdue");
		// Checked, not met: recorded, re-armed to its next slot, settled.
		run.service.gates.waitGate(gate.id, "Slack を確認: まだ");
		expect(wire()).toMatchObject({
			check: {
				last: { at: run.clock.now(), note: "Slack を確認: まだ" },
				nextAt: slot(run.clock.now()),
			},
		});
		expect(
			run.service.board.needsAction().map((one) => one.kind),
		).not.toContain("gate_check");
		// Past its expected time: still asked by gate.check, on its slots.
		run.sent.length = 0;
		run.later(2 * H);
		run.later(61_000);
		const told = run.sent.join("\n");
		expect(told).toContain("[gate.check]");
		expect(told).not.toContain("gate_overdue");
		expect(wire().stalled).toBe(true);
		// Only a gate DevHub cannot check takes it, and only an armed one.
		const mechanical = run.service.gates.newGate({
			conditions: [
				{ kind: "changed", item: "https://github.com/acme/app/issues/9" },
			],
			by: { kind: "party", name: "upstream maintainer" },
			before: ["t1"],
		});
		expect(() => run.service.gates.waitGate(mechanical.id, "x")).toThrow(
			/は DevHub が自分で読みます/u,
		);
		expect(mechanical).not.toHaveProperty("checked");
		expect(wire().check?.everyMs).toBe(30 * MIN);
	});
});

describe("the plan review's skip", () => {
	it("lists each open gate with its age and condition, and asks whether it is still the right wait", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: [taskRef(task.id)],
		});
		run.pass(31 * MIN);
		run.later(0);
		const [review] = run.of("timer.review_plan");
		expect(review!.event).toMatchObject({
			gates: [
				{
					id: 1,
					age: "30 分",
					words: "「Bob の返事」; 満たすのは Bob, %1 の前",
				},
			],
		});
		expect(run.sent.join("\n")).toMatch(
			/ \/ ゲート: gate=1 \(30 分前から; 「Bob の返事」; 満たすのは Bob, %1 の前\)/u,
		);
	});

	it("asks about every open gate, however many stand", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		for (let at = 1; at <= 12; at += 1)
			run.service.gates.newGate({
				conditions: [{ kind: "external", what: `返事 ${String(at)}` }],
				by: { kind: "party", name: "Bob" },
				before: [taskRef(task.id)],
			});
		run.pass(31 * MIN);
		run.later(0);
		const { event } = run.of("timer.review_plan")[0]!;
		expect(
			event.type === "timer.review_plan"
				? event.gates?.map((one) => one.id)
				: undefined,
		).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	});

	it("goes every state_resend while a task is open, and is skipped while nothing changed since the last", async () => {
		const run = world();
		// The leader at its turns throughout: what it is sent is its, never
		// late (a router never seen at work is a DevHub bug). Each review's
		// turn ends (the review's time is when it did, `reviewedAt`).
		run.status(ORCH, "working");
		const review = () => {
			run.pass(31 * MIN);
			run.later(0);
			run.status(ORCH, "idle");
			run.status(ORCH, "working");
		};
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		review();
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// Nothing moved: the next is not sent.
		review();
		review();
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// The work moved (a task added, a member at work on it): the next
		// goes, with the queue.
		const added = run.service.tasks.newTask({ title: "B" });
		run.service.tasks.bindTask(added.id, OTHER);
		run.status(OTHER, "working");
		review();
		const reviews = run.of("timer.review_plan");
		expect(reviews).toHaveLength(2);
		// It says what moved, not the plan: the fork reads that itself.
		expect(reviews[1]!.event).toEqual({
			type: "timer.review_plan",
			open: 2,
			changed: ["%2 追加"],
		});
		// The person acting is a change too.
		review();
		expect(run.of("timer.review_plan")).toHaveLength(2);
		// The person handles a trouble on %2.
		const report = run.service.troubles.fileTrouble({
			taskId: taskId(2),
			blocking: true,
			title: "壊れた",
			markdown: "壊れた",
			origin: "leader",
		});
		run.service.troubles.handleTrouble(report.id, "close");
		review();
		expect(run.of("timer.review_plan")).toHaveLength(3);
	});

	it("goes again after the person wrote to a task's agent themself, once it is at their words; not for a turn of its own", async () => {
		const run = world();
		run.status(ORCH, "working");
		const review = () => {
			run.pass(31 * MIN);
			run.later(0);
			run.status(ORCH, "idle");
			run.status(ORCH, "working");
			return run.of("timer.review_plan").map((one) => one.event);
		};
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		// Already talking with it: the talk's start is no change of its own.
		run.service.directTalk.setDirectTalk(WORKER, true);
		await nextMoment();
		expect(review()).toHaveLength(1);
		run.status(WORKER, "idle");
		run.status(WORKER, "working");
		await nextMoment();
		expect(review()).toHaveLength(1);
		run.status(WORKER, "idle");
		run.service.directTalk.personSent(WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		const reviews = review();
		expect(reviews).toHaveLength(2);
		expect(reviews[1]).toMatchObject({ changed: ["マスターの行い 1 件"] });
	});
});

describe("the plan review over a quiet six hours", () => {
	const SIX_HOURS = 12;
	// In one step, not a sweep for each 30 s of it: a review due on the way
	// goes at its end all the same.
	const halfHour = (run: ReturnType<typeof world>) => {
		run.clock.leap(30 * MIN);
		run.later(0);
		run.status(ORCH, "idle");
		run.status(ORCH, "working");
	};

	it("full, a deadline behind and nothing else moving: one review, then none (the risk's numbers move with the clock, not the plan)", () => {
		const run = world();
		run.status(ORCH, "working");
		const goal = run.service.tasks.newTask({
			title: "goal",
			deadline: run.clock.now() + 40 * H,
		});
		run.service.tasks.bindTask(goal.id, WORKER);
		run.status(WORKER, "working");
		// Behind once half its time is gone; well before it is overdue.
		run.clock.leap(
			run.service.reviews.planNextAt(run.clock.now())! -
				run.clock.now() +
				1_000,
		);
		expect(run.service.board.taskWire(run.store.task(goal.id)!).plan.risk).toBe(
			"behind",
		);
		halfHour(run);
		const after = run.of("timer.review_plan").length;
		for (let step = 0; step < SIX_HOURS; step += 1) halfHour(run);
		expect(run.service.board.taskWire(run.store.task(goal.id)!).plan.risk).toBe(
			"behind",
		);
		expect(run.of("timer.review_plan")).toHaveLength(after);
	});

	it("off with a pinned task: no review either — off sends the person's words and the pinned tasks' own lines, not the whole plan", () => {
		const run = world();
		run.status(ORCH, "working");
		const pinned = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.newTask({ title: "B" });
		run.service.modes.setMode("off");
		run.service.tasks.setPinned(pinned.id, true);
		for (let step = 0; step < SIX_HOURS; step += 1) halfHour(run);
		expect(run.service.reviews.nextReviewAt).toBeUndefined();
		expect(run.of("timer.review_plan")).toEqual([]);
		expect(run.sent.join("\n")).not.toContain("[timer.review_plan]");
	});
});

describe("a plan review on a router turn that failed", () => {
	it("is not counted as run: the next slot asks it again though nothing moved", async () => {
		let lose = true;
		const run = world({
			taken: (agent) =>
				agent === ORCH && lose ? Promise.resolve(false) : undefined,
		});
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.pass(31 * MIN);
		run.later(0);
		await nextMoment();
		expect(run.of("timer.review_plan")).toHaveLength(1);
		// Lost: the review's time is not kept, so nothing moving does not
		// skip the next one.
		lose = false;
		run.status(ORCH, "working");
		run.pass(31 * MIN);
		run.later(0);
		await nextMoment();
		expect(run.of("timer.review_plan")).toHaveLength(2);
	});
});
