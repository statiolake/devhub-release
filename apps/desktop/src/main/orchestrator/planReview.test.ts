/**
 * The plan review (`planReview.ts`): every `state_resend` (30m) while a
 * task is open, counted from the last review — kept across launches — or
 * the orchestrator's start, a fork of its own that holds nothing back; the
 * external gates' checks (`gate.check`), due together on the wall clock's
 * slots and asked as one; and the person's requests (the board's +, which
 * make tasks).
 */

import { describe, expect, it } from "vitest";
import { taskRef } from "../../model/plan.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import { OrchestratorService } from "./orchestratorService.js";
import { nextReviewAt, PLAN_REVIEW_EVERY_MS } from "./planReview.js";
import { forkSubjects } from "./forks.js";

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
		const clock = { now: 1_000_000 };
		const sent: string[] = [];
		const store = options.store ?? TaskStore.inMemory();
		const run = new OrchestratorService({
			store,
			agents: () => [
				{
					id: "orch",
					name: "orchestrator",
					workspaceId: "w",
					workspaceLabel: "w",
					// At rest, taking what it is sent at once: each turn it
					// carries is over at the next reading, so one review never
					// waits behind the last (one turn per subject).
					status: "idle",
					stopping: false,
					presentation: "gui",
				},
			],
			gateRule: () => false,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				...(options.review === undefined
					? {}
					: { state_resend: options.review }),
			}),
			startProblem: () => undefined,
			deliver: (_agent, text) => {
				sent.push(text);
				return {};
			},
			publish: () => undefined,
			now: () => clock.now,
			mode,
		});
		if (options.assign !== false) run.assign("orch");
		else store.setOrchestrator("orch");
		if (options.task !== false && store.tasks().length === 0)
			run.newTask({ title: "API", deadline: clock.now + 30 * 24 * HOUR });
		run.observe();
		sent.length = 0;
		const later = (ms: number) => {
			clock.now += ms;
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
			expect(run.nextReviewAt).toBe(clock.now + every);
			later(every - 1);
			expect(reviews()).toHaveLength(0);
			later(1);
			expect(reviews()).toHaveLength(1);
			// Kept once its turn is over (the next reading): its time, when
			// it was asked.
			expect(run.lastReviewAt).toBeUndefined();
			later(0);
			expect(run.lastReviewAt).toBe(clock.now);
			// Nothing moved since: the next ones are skipped.
			for (let step = 0; step < 3; step++) later(every);
			expect(reviews()).toHaveLength(1);
			// Something moves each time: each goes.
			for (let step = 0; step < 4; step++) {
				run.newTask({
					title: `T${String(step)}`,
					deadline: clock.now + 30 * 24 * HOUR,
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
		run.newTask({ title: "UI" });
		later(30 * MINUTE);
		expect(reviews()).toHaveLength(1);
	});

	it("says explicitly to re-plan, and to say what changed or why nothing did", () => {
		const { later, reviews } = service("full");
		later(30 * MINUTE);
		const [head] = reviews()[0]!.split("\n");
		expect(head).toContain("計画の見直しの時期 (開いているタスク 1 件)");
		expect(head).toContain("前回から: 前回の見直しがない (起動後の最初)");
		expect(head).toContain("devhub --tell --json task plan で計画全体を読む");
		expect(head).toContain("task priority set T1 T2");
		expect(head).toContain("「計画: 変更なし — <短い理由>」と、優先度順を書く");
	});

	it("counts across launches from the last review, kept in the tasks file", () => {
		const first = service("full");
		first.later(30 * MINUTE);
		expect(first.reviews()).toHaveLength(1);
		// Its turn over (the next reading): its time kept.
		first.later(0);
		const reviewedAt = first.store.reviewedAt;
		expect(reviewedAt).toBe(first.clock.now);
		// The next launch, an orchestrator restored (no init): not due again
		// until an interval after the last review.
		const second = service("full", { store: first.store, assign: false });
		second.clock.now = reviewedAt! + 10 * MINUTE;
		second.later(0);
		expect(second.reviews()).toHaveLength(0);
		expect(second.run.nextReviewAt).toBe(reviewedAt! + 30 * MINUTE);
		second.later(20 * MINUTE);
		expect(second.reviews()).toHaveLength(1);
	});

	it("goes once, on turning on, for an orchestrator restored that was never reviewed", () => {
		const { later, reviews, run } = service("off", { assign: false });
		later(HOUR);
		expect(reviews()).toHaveLength(0);
		expect(run.nextReviewAt).toBeUndefined();
		run.setMode("full");
		later(0);
		expect(reviews()).toHaveLength(1);
		later(10 * MINUTE);
		expect(reviews()).toHaveLength(1);
	});

	it("asks for none while off, and one that came due goes when it turns on", () => {
		const { run, later, reviews } = service("off");
		expect(run.nextReviewAt).toBeUndefined();
		later(30 * HOUR);
		expect(reviews()).toHaveLength(0);
		run.setMode("full");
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
			const clock = { now: 0 };
			const sent: string[] = [];
			const run = new OrchestratorService({
				store: TaskStore.inMemory(),
				agents: () => [
					{
						id: "orch",
						name: "orchestrator",
						workspaceId: "w",
						workspaceLabel: "w",
						status: "idle",
						stopping: false,
						presentation: "gui",
					},
				],
				gateRule: () => false,
				settings: () => ({
					...DEFAULT_ORCHESTRATOR,
					event_prompt: "{EVENT}",
					events: ["*", "!timer.*", "!task.*"],
				}),
				invariant: () => ({ items: [], agents: [] }),
				startProblem: () => undefined,
				deliver: (_agent, text) => {
					sent.push(text);
					return {};
				},
				publish: () => undefined,
				now: () => clock.now,
				mode,
			});
			run.assign("orch");
			run.newTask({ title: "リリース" });
			const external = (what: string, by: string) =>
				run.newGate({
					conditions: [{ kind: "external", what }],
					by: { kind: "party", name: by },
					before: [taskRef(1)],
					expectMs: 30 * 24 * HOUR,
				});
			// Armed at 0 and at 12 minutes: both fall due in the 30-minute slot.
			external("Bob の承認", "human: Bob");
			clock.now = 12 * MINUTE;
			external("法務の OK", "human: legal");
			const later = (ms: number) => {
				clock.now += ms;
				run.observe();
			};
			const checks = () => sent.filter((text) => text.includes("[gate.check]"));
			later(17 * MINUTE);
			expect(checks()).toHaveLength(0);
			later(MINUTE + 1_000);
			expect(checks()).toHaveLength(1);
			const lines = checks()[0]!.split("\n");
			expect(lines[0]).toMatch(
				/^\[gate\.check\] — 外のこと \(DevHub からは見えないもの\) を待つゲート 2 件の確認の時期: 満たされていますか？ .*task gate pass G --note .*task gate wait G --note .*解決: /u,
			);
			expect(lines.slice(1)).toEqual([
				expect.stringMatching(
					/^ {2}gate=1 「Bob の承認」 by human: Bob — 待っているもの: %1。前回の確認: まだ一度もない。30分ごとに聞く。task gate pass 1 \/ task gate wait 1 --note "…"$/u,
				),
				expect.stringMatching(/^ {2}gate=2 「法務の OK」 by human: legal — /u),
			]);
			// gate 1 answered "still not": re-armed to its next slot (60m);
			// gate 2 left unanswered: it stays due, and both go in the next one.
			run.waitGate(1, "Slack を確認: まだ");
			later(15 * MINUTE);
			expect(checks()).toHaveLength(1);
			later(15 * MINUTE);
			expect(checks()).toHaveLength(2);
			expect(checks()[1]).toContain("gate=1 「Bob の承認」");
			expect(checks()[1]).toContain("「Slack を確認: まだ」");
			expect(checks()[1]).toContain("gate=2 「法務の OK」");
			expect(checks()[1]).toContain("前回の確認: まだ一度もない");
			// Both answered: nothing more is asked.
			run.passGate(2, "法務から OK");
			run.waitGate(1, "まだ");
			const count = checks().length;
			later(20 * MINUTE);
			expect(checks()).toHaveLength(count);
		},
	);
});

describe("the person's requests", () => {
	function service(mode: "full" | "off") {
		const sent: string[] = [];
		const run = new OrchestratorService({
			store: TaskStore.inMemory(),
			agents: () => [
				{
					id: "orch",
					name: "orchestrator",
					workspaceId: "w",
					workspaceLabel: "w",
					status: "idle",
					stopping: false,
					presentation: "gui",
				},
			],
			gateRule: () => false,
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			startProblem: () => undefined,
			deliver: (_agent, text) => {
				sent.push(text);
				return {};
			},
			publish: () => undefined,
			now: () => 5_000,
			mode,
		});
		run.assign("orch");
		sent.length = 0;
		return { run, sent };
	}

	it("is a task on the board at once (runnable: nothing is before it), and goes as the person's own message", () => {
		const { run, sent } = service("full");
		const made = run.request(
			"請求書 CSV の文字化けを直す\n\n取引先から報告あり",
		);
		expect(sent).toEqual([
			`%${String(made.id)} マスターからの依頼 (この依頼からタスクを作りました。devhub --tell task edit ${String(made.id)} で題名を整え、エージェントの割り当てで進めてください。Issue のある仕事なら、その Issue のタスクを作り直す (task new --issue)。既存のタスクへの指示として統合できるなら、そのエージェントに伝えたうえでこのタスクはすぐ完了にしてよい):\n請求書 CSV の文字化けを直す\n\n取引先から報告あり`,
		]);
		// Taken (`sentAt`) once the turn that carried it is over: here the
		// main leader's, over at the next reading.
		expect(run.wire().inProgress[0]?.request?.sentAt).toBeUndefined();
		run.observe();
		expect(run.wire().inProgress).toEqual([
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
		const { run, sent } = service("off");
		run.request("ログを調べる");
		expect(sent.some((text) => text.includes("ログを調べる"))).toBe(true);
		const made = run.wire().inProgress[0]!;
		run.observe();
		expect(run.task(made.id)?.request?.sentAt).toBe(5_000);
	});

	it("sent with no orchestrator running, waits for one, and goes once it starts", () => {
		const sent: string[] = [];
		let assigned = false;
		const run = new OrchestratorService({
			store: TaskStore.inMemory(),
			agents: () =>
				assigned
					? [
							{
								id: "orch",
								name: "orchestrator",
								workspaceId: "w",
								workspaceLabel: "w",
								status: "idle",
								stopping: false,
								presentation: "gui",
							},
						]
					: [],
			gateRule: () => false,
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			startProblem: () => undefined,
			deliver: (_agent, text) => {
				sent.push(text);
				return {};
			},
			publish: () => undefined,
			now: () => 5_000,
			mode: "full",
		});
		run.request("まだ誰もいない");
		expect(sent).toHaveLength(0);
		assigned = true;
		run.assign("orch");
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
