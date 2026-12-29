import { nextMoment } from "../../model/waiting.testKit.js";
import { agentMarks } from "../../model/condition.js";
import type { AgentStop } from "../../model/agentReading.js";
import { taskStateWords } from "../../model/taskState.js";
import { describe, expect, it } from "vitest";
import { bothRead } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	ORCH,
	WORKER,
	ISSUE_URL,
	causes,
	failures,
	world,
	issue,
	H,
	MIN,
} from "./orchestratorWorld.testKit.js";

describe("the network away (docs/orchestrator.md, 「The network away」)", () => {
	type Run = ReturnType<typeof world>;
	const sweeps = async (run: Run, minutes: number) => {
		for (let at = 0; at < minutes * MIN; at += SWEEP_INTERVAL_MS) {
			run.later(SWEEP_INTERVAL_MS);
			await nextMoment();
		}
	};
	/** A world whose network the test turns off and on; its reads fail without one. */
	const networked = (ports: Partial<OrchestratorServicePorts> = {}) => {
		const net = { online: true };
		const alerts: number[] = [];
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return net.online
					? Promise.resolve()
					: Promise.reject(new Error("getaddrinfo ENOTFOUND api.github.com"));
			},
			ports: {
				online: () => net.online,
				troubleRaised: (report) => alerts.push(report.id),
				...ports,
			},
		});
		return { net, run, alerts, reads };
	};

	it("tries nothing, counts nothing and rings nothing: the task says that it waits for the network, and all is tried once it is back", async () => {
		const { net, run, alerts, reads } = networked();
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		net.online = false;
		reads.length = 0;
		run.sent.length = 0;
		await sweeps(run, 9 * 60);
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "network" },
		});
		expect(
			taskStateWords(
				run.service.board.taskWire(run.store.task(task.id)!).state,
			),
		).toBe("待機 (ネットワーク待ち)");
		expect(reads).toEqual([]);
		expect(run.sent).toEqual([]);
		expect(failures(run, task.id)).toEqual([]);
		expect(run.service.troubles.all()).toEqual([]);
		expect(run.notices.size).toBe(0);
		net.online = true;
		await sweeps(run, 1);
		expect(
			run.sent.filter((one) =>
				one.startsWith(`[task.notice] %${String(task.id)}`),
			),
		).toHaveLength(1);
		expect(alerts).toEqual([]);
	});

	it("counts no failure of what was under way when it went, nor of the first minute it is back", async () => {
		const pendingReads: ((error: Error) => void)[] = [];
		const net = { online: true };
		const run = world({
			items: [issue()],
			readCard: () =>
				new Promise((_resolve, reject) => {
					pendingReads.push(reject);
				}),
			ports: { online: () => net.online },
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.later(1_000);
		await nextMoment();
		expect(pendingReads).toHaveLength(1);
		net.online = false;
		run.later(1_000);
		net.online = true;
		run.later(1_000);
		pendingReads[0]!(new Error("socket hang up"));
		await nextMoment();
		await nextMoment();
		expect(failures(run, task.id)).toEqual([["read", 0]]);
		await sweeps(run, 1);
		expect(pendingReads.length).toBeGreaterThan(1);
		run.later(MIN);
		pendingReads.at(-1)!(new Error("502"));
		await nextMoment();
		await nextMoment();
		expect(failures(run, task.id)).toEqual([["read", 1]]);
	});

	it("what failed before it went is tried at once when it is back, however far off its next try", async () => {
		const { net, run, reads } = networked();
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.store.setFailures(task.id, () => [
			{
				act: "read" as const,
				reason: bothRead("502"),
				tries: 2,
				since: run.clock.now(),
				at: run.clock.now(),
				next: run.clock.now() + 10 * H,
			},
		]);
		net.online = false;
		run.later(1_000);
		await sweeps(run, 30);
		// Not 再試行 at a time: without a network that time tries nothing.
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).retry,
		).toBeUndefined();
		net.online = true;
		reads.length = 0;
		run.later(1_000);
		await nextMoment();
		await nextMoment();
		expect(reads).toEqual([ISSUE_URL]);
		expect(failures(run, task.id)).toEqual([]);
	});

	it("keeps what stood before it went as it is: neither closed nor said again", async () => {
		const { net, run, alerts } = networked();
		const at = run.agents.findIndex((one) => one.id === ORCH);
		run.agents.splice(at, 1);
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		await sweeps(run, 3);
		expect(causes(run)).toEqual([["no_leader", [task.id]]]);
		net.online = false;
		await sweeps(run, 60);
		expect(causes(run)).toEqual([["no_leader", [task.id]]]);
		net.online = true;
		await sweeps(run, 5);
		expect(causes(run)).toEqual([["no_leader", [task.id]]]);
		expect(alerts).toHaveLength(1);
	});

	it("a wake is a return: what failed on the way into the sleep is tried at once and is not counted", async () => {
		const { run, reads } = networked();
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.store.setFailures(task.id, () => [
			{
				act: "read" as const,
				reason: bothRead("502"),
				tries: 1,
				since: run.clock.now(),
				at: run.clock.now(),
				next: run.clock.now() + 10 * H,
			},
		]);
		run.clock.jump(9 * H);
		reads.length = 0;
		run.service.modes.wake();
		run.later(1_000);
		await nextMoment();
		await nextMoment();
		expect(reads).toEqual([ISSUE_URL]);
		expect(run.service.troubles.all()).toEqual([]);
	});

	it("a member stopped by it is no report: it gets going again once the network is back, once; stopped again, it is one", async () => {
		const restarted: string[] = [];
		const { net, run } = networked({
			retryAgent: (agentId) => {
				restarted.push(agentId);
				return Promise.resolve();
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		net.online = false;
		(
			run.agents.find((one) => one.id === WORKER) as {
				stop?: AgentStop;
			}
		).stop = { kind: "failed", reason: bothRead("fetch failed") };
		run.status(WORKER, "error");
		await sweeps(run, 10);
		expect(run.service.troubles.all()).toEqual([]);
		expect(restarted).toEqual([]);
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "network" },
		});
		net.online = true;
		run.later(1_000);
		await nextMoment();
		expect(restarted).toEqual([WORKER]);
		// Its stop still reads: said now, as any.
		run.later(1_000);
		await nextMoment();
		expect(restarted).toEqual([WORKER]);
		expect(
			run.service.troubles
				.all()
				.filter(troubleOpen)
				.map((one) => one.condition),
		).toEqual([
			expect.objectContaining({
				kind: "member_stopped",
				marks: agentMarks(WORKER),
			}),
		]);
	});
});
