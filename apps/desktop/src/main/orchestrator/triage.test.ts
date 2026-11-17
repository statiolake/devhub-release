/**
 * The review (`triage.ts`): never on a schedule of its own but at most once
 * per `review_interval` (a day), counted from the last review — kept across
 * launches — or the orchestrator's start; the open tasks it lists (stale
 * ones with why), and the person's requests (the board's +, which make
 * tasks).
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import { OrchestratorService } from "./orchestratorService.js";
import { nextReviewAt, reviewIntervalMs } from "./triage.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("the review's schedule", () => {
	it("is at most once per review_interval, now when never anchored, never while off or with it off", () => {
		expect(reviewIntervalMs("24h")).toBe(24 * HOUR);
		expect(reviewIntervalMs("off")).toBeUndefined();
		expect(nextReviewAt("full", 1000, 24 * HOUR, 5000)).toBe(1000 + 24 * HOUR);
		expect(nextReviewAt("saving", 1000, 24 * HOUR, 5000)).toBe(
			1000 + 24 * HOUR,
		);
		expect(nextReviewAt("full", undefined, 24 * HOUR, 5000)).toBe(5000);
		expect(nextReviewAt("off", 1000, 24 * HOUR, 5000)).toBeUndefined();
		expect(nextReviewAt("full", 1000, undefined, 5000)).toBeUndefined();
	});

	function service(
		mode: "full" | "saving" | "off" = "full",
		options: {
			readonly store?: TaskStore;
			readonly review?: string;
			readonly assign?: boolean;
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
					status: "idle",
					stopping: false,
				},
			],
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				...(options.review === undefined
					? {}
					: { review_interval: options.review }),
			}),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
			publish: () => undefined,
			now: () => clock.now,
			mode,
		});
		if (options.assign !== false) run.assign("orch");
		else store.setOrchestrator("orch");
		run.observe();
		sent.length = 0;
		const later = (ms: number) => {
			clock.now += ms;
			run.observe();
		};
		const triages = () => sent.filter((text) => text.includes("[triage]"));
		return { run, sent, clock, later, triages, store };
	}

	it("asks for no review within the day: none in 8 hours, full or saving", () => {
		for (const mode of ["full", "saving"] as const) {
			const { run, later, triages, clock } = service(mode);
			expect(run.nextTriageAt).toBe(clock.now + 24 * HOUR);
			for (let hour = 0; hour < 8; hour++) later(HOUR);
			expect(triages()).toHaveLength(0);
		}
	});

	it("asks for one a day after the start, and the next a day after that", () => {
		const { run, later, triages, clock } = service("full");
		later(24 * HOUR - 1);
		expect(triages()).toHaveLength(0);
		later(1);
		expect(triages()).toHaveLength(1);
		expect(run.triagedAt).toBe(clock.now);
		later(23 * HOUR);
		expect(triages()).toHaveLength(1);
		later(HOUR);
		expect(triages()).toHaveLength(2);
	});

	it("counts across launches from the last review, kept in the tasks file", () => {
		const first = service("full");
		first.later(24 * HOUR);
		expect(first.triages()).toHaveLength(1);
		const reviewedAt = first.store.reviewedAt;
		expect(reviewedAt).toBe(first.clock.now);
		// The next launch, an orchestrator restored (no init): not due again
		// until a day after the last review.
		const second = service("full", { store: first.store, assign: false });
		second.clock.now = reviewedAt! + 2 * HOUR;
		second.later(0);
		expect(second.triages()).toHaveLength(0);
		expect(second.run.nextTriageAt).toBe(reviewedAt! + 24 * HOUR);
		second.later(22 * HOUR);
		expect(second.triages()).toHaveLength(1);
	});

	it("goes once, on turning on, for an orchestrator restored that was never reviewed", () => {
		const { later, triages, run } = service("off", { assign: false });
		later(HOUR);
		expect(triages()).toHaveLength(0);
		expect(run.nextTriageAt).toBeUndefined();
		run.setMode("full");
		later(0);
		expect(triages()).toHaveLength(1);
		later(8 * HOUR);
		expect(triages()).toHaveLength(1);
	});

	it("asks for none with review_interval off", () => {
		const { later, triages, run } = service("full", { review: "off" });
		expect(run.nextTriageAt).toBeUndefined();
		for (let day = 0; day < 3; day++) later(24 * HOUR);
		expect(triages()).toHaveLength(0);
	});

	it("asks for none while off, and one that came due goes when it turns on", () => {
		const { run, later, triages } = service("off");
		expect(run.nextTriageAt).toBeUndefined();
		later(30 * HOUR);
		expect(triages()).toHaveLength(0);
		run.setMode("full");
		later(0);
		expect(triages()).toHaveLength(1);
	});

	it("lists the open tasks for the re-check, the maybe-stale ones with why, and says which must be resolved now", () => {
		const PR = "https://github.com/acme/pay/pull/12";
		const items = [
			{
				item: { repo: "acme/pay", number: 12, url: PR },
				kind: "pr" as const,
				state: "merged" as const,
				assignedToMe: true,
				projects: [],
			},
		];
		const clock = { now: 1_000_000 };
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
				},
			],
			invariant: () => ({ items, agents: [] }),
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
			publish: () => undefined,
			now: () => clock.now,
			mode: "full",
		});
		run.assign("orch");
		const old = run.newTask({ title: "決済のタイムアウト", links: [PR] });
		run.newTask({ title: "別件" });
		run.newTask({ title: "終わった仕事" });
		run.completeTask(3, undefined);
		const later = (ms: number) => {
			clock.now += ms;
			run.observe();
		};
		const triages = () => sent.filter((text) => text.includes("[triage]"));
		later(8 * HOUR);
		// Nothing periodic: no review within the day.
		expect(triages()).toHaveLength(0);
		later(16 * HOUR);
		expect(triages()).toHaveLength(1);
		const lines = triages()[0]!.split("\n");
		expect(lines[0]).toContain("まだ成り立つか");
		expect(lines[0]).not.toContain("--priority");
		expect(lines.slice(1, 3)).toEqual([
			`  task=${String(old.id)}「決済のタイムアウト」 処理中 — 古いかも: PR acme/pay#12 はマージ済み`,
			"  task=2「別件」 処理中",
		]);
		// What stands was told on its edge already (at the first look, 8
		// hours in): the review does not repeat it, but its one reminder —
		// 16 hours as it was told, past needs_action_reminder — rides along.
		// Both are runnable with no agent, and unplaced: four reminders.
		expect(lines.slice(3)).toHaveLength(4);
		for (const line of lines.slice(3))
			expect(line).toMatch(/\(再通知: .* に伝えたまま変わっていません\)$/u);
		expect(lines.slice(3)).toContainEqual(
			expect.stringMatching(
				/^\[needs_action\] task=2「別件」 — no_agent \(再通知/u,
			),
		);
		expect(
			sent.filter((text) => text.includes("[needs_action] task=2「別件」")),
		).toHaveLength(2);
		// The merged pull request was told once, as soon as it was read.
		expect(
			sent.filter((text) => text.includes("[task.obsolete] task=1")),
		).toHaveLength(1);
		// The board and the CLI carry the mark too.
		expect(
			run.wire().inProgress.find((one) => one.id === old.id)?.mayBeStale
				?.reasons,
		).toEqual(["PR acme/pay#12 はマージ済み"]);
		// Still marked at the next review: it was already when the last went.
		later(24 * HOUR);
		expect(triages()[1]!.split("\n")[1]).toContain(
			"(前回の triage から: この triage で解決する)",
		);
		// Resolved: done, it is off the list and the mark goes.
		run.completeTask(old.id, "マージ済みで完了");
		later(24 * HOUR);
		expect(triages()[2]).not.toContain(`task=${String(old.id)}「`);
	});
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
				},
			],
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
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
			`task=${String(made.id)} 人からの依頼 (この依頼からタスクを作りました。devhub --tell task edit ${String(made.id)} で題名を整え、task link / エージェントの割り当てで進めてください):\n請求書 CSV の文字化けを直す\n\n取引先から報告あり`,
		]);
		expect(run.wire().inProgress).toEqual([
			expect.objectContaining({
				id: made.id,
				title: "請求書 CSV の文字化けを直す",
				status: "in_progress",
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
		expect(run.wire().inProgress[0]?.request?.sentAt).toBe(5_000);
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
							},
						]
					: [],
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" }),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
			publish: () => undefined,
			now: () => 5_000,
			mode: "full",
		});
		run.request("まだ誰もいない");
		expect(sent).toHaveLength(0);
		assigned = true;
		run.assign("orch");
		expect(sent.filter((text) => text.includes("まだ誰もいない"))).toHaveLength(
			1,
		);
		// Seen again on the next projection: not sent twice.
		run.observe();
		expect(sent.filter((text) => text.includes("まだ誰もいない"))).toHaveLength(
			1,
		);
	});
});
