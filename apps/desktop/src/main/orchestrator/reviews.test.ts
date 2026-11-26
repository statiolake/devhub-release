import { withoutStanding } from "./events.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { DecisionLog, type Decision } from "./decisions.js";
import { OrchestratorService, type LiveAgent } from "./orchestratorService.js";
import {
	REVIEW_BATCH,
	REVIEW_EVERY_MS,
	ReviewQueue,
	highImpact,
	type ReviewItem,
} from "./reviews.js";
import { TaskStore } from "./taskStore.js";

const tick = async () => {
	for (let at = 0; at < 5; at++)
		await new Promise((done) => setTimeout(done, 0));
};

function record(over: Partial<Decision>): Decision {
	return { id: 1, at: 0, kind: "action", text: "x", ...over };
}

const item = (over: Partial<ReviewItem> = {}): ReviewItem => ({
	key: "fork-1",
	label: "task=1 の対応",
	summary: "[fork] task=1: 決めた",
	decisions: [],
	...over,
});

describe("review items", () => {
	it("send a high-impact one at once, with what waits; batch the rest by count and by time", () => {
		const sent: string[] = [];
		const timers: (() => void)[] = [];
		const queue = new ReviewQueue({
			send: (text) => sent.push(text),
			setTimer: (ms, run) => {
				expect(ms).toBe(REVIEW_EVERY_MS);
				timers.push(run);
				return { cancel: () => undefined };
			},
		});
		queue.add(item());
		expect(sent).toEqual([]);
		queue.add(item({ key: "fork-2", high: "実行順を変えた" }));
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain("fork-1");
		expect(sent[0]).toContain("★ 実行順を変えた");
		expect(sent[0]).toMatch(/OK とだけ/u);
		for (let at = 0; at < REVIEW_BATCH; at++) queue.add(item());
		expect(sent).toHaveLength(2);
		queue.add(item());
		timers.at(-1)!();
		expect(sent).toHaveLength(3);
	});

	it("are high-impact for a re-plan, another task touched, an escalation, an agent stopped, repeated refusals", () => {
		expect(highImpact([], [1])).toBeUndefined();
		expect(
			highImpact(
				[record({ task: 1, effects: [{ kind: "agent", agent: "a" }] })],
				[1],
			),
		).toBeUndefined();
		expect(
			highImpact([record({ effects: [{ kind: "order", before: [] }] })], [1]),
		).toContain("実行順");
		expect(highImpact([record({ task: 2 })], [1])).toContain("task=2");
		expect(
			highImpact(
				[record({ effects: [{ kind: "escalation", escalation: 3 }] })],
				[1],
			),
		).toContain("起票");
		expect(highImpact([record({ text: "agent-stop: …" })], [1])).toContain(
			"止めた",
		);
		expect(
			highImpact(
				[
					record({ kind: "action.refused" }),
					record({ kind: "action.refused" }),
				],
				[1],
			),
		).toContain("2 回");
	});
});

describe("the reviewer", () => {
	const ORCH = "orch-0000";
	function world(review: "on" | "off") {
		const decisions = DecisionLog.inMemory();
		const sent: string[] = [];
		const timers: (() => void)[] = [];
		const agents: LiveAgent[] = [
			{
				id: ORCH,
				name: "orchestrator",
				workspaceId: "w",
				workspaceLabel: "w",
				status: "idle",
				stopping: false,
			},
		];
		const service = new OrchestratorService({
			store: TaskStore.inMemory(),
			decisions,
			agents: () => agents,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				delivery: "scratch",
				review,
			}),
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(withoutStanding(text)),
			busy: () => false,
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					const id = `handler-${String(agents.length)}`;
					agents.push({
						id,
						name: request.label,
						workspaceId: "w",
						workspaceLabel: "w",
						status: "idle",
						stopping: false,
					});
					return Promise.resolve(id);
				},
				finished: () => Promise.resolve("task=1 の担当に渡した"),
				close: () => undefined,
			},
			setTimer: (_ms, run) => {
				timers.push(run);
				return { cancel: () => undefined };
			},
			mode: "full",
		});
		service.assign(ORCH);
		service.observe();
		sent.length = 0;
		const turn = async (id: string) => {
			const at = agents.findIndex((one) => one.id === id);
			agents[at] = { ...agents[at]!, status: "working" };
			service.observe();
			agents[at] = { ...agents[at]!, status: "idle" };
			service.observe();
			await tick();
		};
		return { service, decisions, sent, timers, agents, turn };
	}

	const BODY =
		"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない";

	async function handled(run: ReturnType<typeof world>, act: () => void) {
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		run.sent.length = 0;
		await run.service.answer(one.id, "承認する");
		await tick();
		const handler = run.agents.at(-1)!.id;
		act.call(undefined);
		run.decisions.append(
			{
				kind: "decision",
				by: handler,
				task: task.id,
				text: "担当に続きを指示",
			},
			Date.now() + 1,
		);
		await run.turn(handler);
		return { handler, task };
	}

	it("is sent each handler run as a review item, batched, instead of its summary; OK changes nothing", async () => {
		const run = world("on");
		const { task } = await handled(run, () => undefined);
		// Batched: nothing yet, and no [fork] summary for the router.
		expect(run.sent).toEqual([]);
		const before = JSON.stringify(run.service.wire().inProgress);
		run.timers.at(-1)!();
		const review = run.sent.find((one) => one.startsWith("[review]"));
		expect(review).toBeDefined();
		expect(review).toContain("担当に続きを指示");
		expect(review).toContain(`task=${String(task.id)}`);
		expect(run.sent.some((one) => one.startsWith("[fork]"))).toBe(false);
		// The reviewer's OK is a reply to the router's own conversation:
		// nothing reads it, nothing moves.
		expect(JSON.stringify(run.service.wire().inProgress)).toBe(before);
	});

	it("is sent a high-impact run at once", async () => {
		const run = world("on");
		await handled(run, () => {
			const handler = run.agents.at(-1)!.id;
			run.decisions.append(
				{
					kind: "action",
					by: handler,
					text: "task-order: Run queue: …",
					effects: [{ kind: "order", before: [] }],
				},
				Date.now() + 1,
			);
		});
		const review = run.sent.find((one) => one.startsWith("[review]"));
		expect(review).toContain("★ 実行順を変えた");
		expect(review).toContain("(取り消し可)");
	});

	it("is off by default: summaries go to the router as before", async () => {
		const run = world("off");
		await handled(run, () => undefined);
		run.timers.forEach((one) => one());
		expect(run.sent.some((one) => one.startsWith("[review]"))).toBe(false);
	});

	it("stops a running handler: forks stop", async () => {
		const run = world("on");
		const task = run.service.newTask({ title: "移行" });
		const one = run.service.raise({
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answer(one.id, "承認する");
		await tick();
		const running = run.service.forkList().find((f) => f.state === "working")!;
		expect(run.service.stopFork(running.key)).toBe(true);
		expect(run.service.forkList().some((f) => f.state === "working")).toBe(
			false,
		);
		expect(run.service.stopFork(running.key)).toBe(false);
	});
});
