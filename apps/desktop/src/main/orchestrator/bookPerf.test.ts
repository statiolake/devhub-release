/*
 * The cost of a projection (`observe`) on a realistic board: the main
 * process runs it on every snapshot, so it must stay small and bounded —
 * no whole-snapshot rebuilds (`ports.agents` read a bounded number of
 * times, not once per task or per delivery), no plan per task.
 *
 * `DEVHUB_BOOK_PERF=1` prints the timings (the numbers in the commit).
 */
import { describe, expect, it } from "vitest";
import {
	DEFAULT_AUTO_OFF,
	DEFAULT_ORCHESTRATOR,
} from "../../model/orchestratorSettings.js";
import { EMPTY_TASKS, type QueuedStart, type Task } from "../../model/tasks.js";
import { taskRef } from "../../model/plan.js";
import { DecisionLog } from "./decisions.js";
import type { ItemFacts } from "./invariant.js";
import { admitOf } from "../../model/queueBook.js";
import { TaskStore } from "./taskStore.js";
import { OrchestratorService, type LiveAgent } from "./orchestratorService.js";

const ORCH = "orch-0000";
const agentId = (n: number) =>
	`${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;

function board(tasks: number) {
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
	const reads = { agents: 0 };
	const clock = { now: 1_000_000 };
	let forkCount = 0;
	const service = new OrchestratorService({
		store: TaskStore.inMemory(),
		agents: () => {
			reads.agents += 1;
			return agents;
		},
		settings: () => ({
			...DEFAULT_ORCHESTRATOR,
			events: ["*"],
			fork_deliveries: true,
			event_prompt: "{EVENT}",
			auto_off: { ...DEFAULT_AUTO_OFF, enabled: false },
		}),
		startProblem: () => undefined,
		// Handlers that never finish: the deliveries after the cap wait.
		forks: {
			problem: () => undefined,
			forkable: () => true,
			start: () => {
				forkCount += 1;
				const id = `f${String(forkCount)}${"0".repeat(30)}`;
				agents.push({
					id,
					name: "fork",
					workspaceId: "w",
					workspaceLabel: "w",
					status: "working",
					stopping: false,
				});
				return Promise.resolve(id);
			},
			finished: () => new Promise(() => undefined),
			close: () => undefined,
		},
		deliver: () => undefined,
		busy: () => false,
		acknowledged: () => undefined,
		publish: () => undefined,
		personMessage: () => Promise.resolve({}),
		invariant: () => ({
			items: [],
			agents: agents.map((agent) => ({
				id: agent.id,
				name: agent.name,
				ws: agent.workspaceLabel,
				workspaceId: agent.workspaceId,
				managed: true,
				status: agent.status,
				stopping: agent.stopping,
			})),
		}),
		runWaitCommand: () => ({
			exit: new Promise(() => undefined),
			cancel: () => undefined,
		}),
		now: () => clock.now,
		startQueued: () => new Promise(() => undefined),
		mode: "full",
	});
	service.assign(ORCH);
	// Every third task has an agent (some at work), a few hold a start.
	for (let id = 1; id <= tasks; id++) {
		const task = service.newTask({ title: `task ${String(id)}` });
		if (id % 3 === 0) {
			const agent: LiveAgent = {
				id: agentId(id),
				name: `agent ${String(id)}`,
				workspaceId: "w",
				workspaceLabel: "w",
				status: id % 2 === 0 ? "working" : "idle",
				stopping: false,
			};
			agents.push(agent);
			service.bindTask(task.id, [agent.id]);
		} else if (id % 7 === 0) service.queueStart(task.id, START(task.id));
	}
	service.observe();
	return { service, agents, reads, clock };
}

const START = (task: number): QueuedStart => ({
	at: 1,
	verb: "agent-new",
	command: {
		verb: "agent-new",
		workspace: "w",
		profile: "claude",
		presentation: "gui",
		managed: true,
		task,
		prompt: "go",
	},
	caller: { agentId: ORCH, machine: "local" },
	profile: "claude",
	prompt: "go",
});

/** `rounds` projections, an agent's status moving on each. */
function project(run: ReturnType<typeof board>, rounds: number) {
	const reads = run.reads.agents;
	const started = performance.now();
	for (let round = 0; round < rounds; round++) {
		const one = run.agents[1 + (round % (run.agents.length - 1))] as {
			status: string;
		};
		one.status = one.status === "working" ? "idle" : "working";
		run.clock.now += 1_000;
		run.service.observe();
	}
	return {
		ms: performance.now() - started,
		reads: run.reads.agents - reads,
	};
}

const report = (line: string) => {
	if (process.env["DEVHUB_BOOK_PERF"] === "1")
		console.log(`[book-perf] ${line}`);
};

describe("a projection's cost", () => {
	it("20 tasks, several agents, deliveries waiting: each projection is a few ms at most", () => {
		const run = board(20);
		project(run, 10); // warm up
		const { ms, reads } = project(run, 100);
		const wireAt = performance.now();
		for (let n = 0; n < 100; n++) run.service.wire();
		const wire = (performance.now() - wireAt) / 100;
		report(
			`20 tasks: observe ${(ms / 100).toFixed(2)} ms, wire ${wire.toFixed(2)} ms, ports.agents ${String(reads / 100)} per projection`,
		);
		// Generous: a slow CI runner, not a target.
		expect(ms / 100).toBeLessThan(25);
	});

	it("50 tasks × 100 projections stay under 3 s, reading the agents a bounded number of times, not once per task", () => {
		const small = board(20);
		const few = project(small, 20).reads / 20;
		const run = board(50);
		const { ms, reads } = project(run, 100);
		report(
			`50 tasks × 100: ${ms.toFixed(0)} ms, ports.agents ${String(reads / 100)} per projection`,
		);
		expect(ms).toBeLessThan(3_000);
		// The same handful with 50 tasks as with 20: never per task, per
		// handle or per delivery.
		expect(reads / 100).toBeLessThan(40);
		expect(reads / 100).toBeLessThan(few + 6);
	});
});

describe("the narrow readings agree with the book", () => {
	/** A small seeded generator, so a failure replays. */
	const random = (seed: number) => {
		let state = seed;
		return () => {
			state = (state * 1103515245 + 12345) % 2 ** 31;
			return state / 2 ** 31;
		};
	};
	const STATUSES = ["working", "background", "idle", "waiting", "error"];

	it("処理中 by the narrow reading (the fork pump's hold, the router's handles) is the book's processing, and admit is the book's admitOf", () => {
		const next = random(11);
		for (let round = 0; round < 30; round++) {
			const run = board(12);
			for (let step = 0; step < 15; step++) {
				for (const agent of run.agents.slice(1) as {
					status: string;
					stopping: boolean;
					sending?: boolean;
				}[]) {
					agent.status = STATUSES[Math.floor(next() * STATUSES.length)]!;
					agent.stopping = next() < 0.1;
					if (next() < 0.1) agent.sending = true;
					else delete agent.sending;
				}
				run.clock.now += Math.floor(next() * 40_000);
				const id = 1 + Math.floor(next() * 12);
				if (next() < 0.3) {
					const before = run.service.book();
					const expected = admitOf(before, id, false).ok;
					expect(run.service.admit(id, "test"), `admit ${String(id)}`).toBe(
						expected,
					);
				}
				if (next() < 0.5) run.service.observe();
				const book = run.service.book();
				for (const task of run.service.tasks())
					expect(
						run.service.processingNow(task.id),
						`round ${String(round)} step ${String(step)} task ${String(task.id)}`,
					).toBe(book.states.get(task.id)?.kind === "processing");
			}
		}
	});

	it("the board, task plan and the states read one book: every count agrees", () => {
		const run = board(20);
		project(run, 7);
		const book = run.service.book();
		const wire = run.service.wire();
		expect(wire.plan.run?.running).toEqual(book.running);
		expect(wire.plan.run?.queue).toEqual(book.queue);
		for (const task of [...wire.inProgress, ...wire.waiting, ...wire.answer])
			expect(task.plan.place).toEqual(book.states.get(task.id));
		expect([...run.service.taskStates()]).toEqual([...book.states]);
	});
});

describe("closed escalations cost nothing per projection", () => {
	const REC = { text: "推奨どおりに進める", reversible: true } as const;
	/** `board(tasks)` with `closed` escalations raised and withdrawn, round robin over the tasks. */
	function withHistory(tasks: number, closed: number) {
		const run = board(tasks);
		for (let n = 0; n < closed; n++) {
			const one = run.service.raise({
				recommendation: REC,
				taskId: 1 + (n % tasks),
				byDevhub: true,
				title: `q${String(n)}`,
				markdown: "body",
			});
			run.service.withdraw(one.id, "moved on");
		}
		run.service.observe();
		return run;
	}
	const timeOf = (run: ReturnType<typeof board>) => {
		project(run, 5);
		const { ms } = project(run, 40);
		const at = performance.now();
		for (let n = 0; n < 40; n++) run.service.wire();
		return { observe: ms / 40, wire: (performance.now() - at) / 40 };
	};

	it("a projection and a board with 300 closed escalations cost what they cost with none", () => {
		const bare = timeOf(withHistory(20, 0));
		const many = timeOf(withHistory(20, 300));
		report(
			`20 tasks: observe ${bare.observe.toFixed(2)} → ${many.observe.toFixed(2)} ms, wire ${bare.wire.toFixed(2)} → ${many.wire.toFixed(2)} ms with 300 closed escalations`,
		);
		expect(many.observe).toBeLessThan(bare.observe * 3 + 5);
		expect(many.wire).toBeLessThan(bare.wire * 3 + 5);
	});

	it(
		"20 → 200 tasks, each with escalations: near-linear, never tasks × tasks",
		{ timeout: 120_000 },
		() => {
			const small = timeOf(withHistory(20, 40));
			const large = timeOf(withHistory(200, 400));
			report(
				`observe 20 → 200 tasks: ${small.observe.toFixed(2)} → ${large.observe.toFixed(2)} ms; wire ${small.wire.toFixed(2)} → ${large.wire.toFixed(2)} ms`,
			);
			// Ten times the tasks: linear is ~10x; tasks × tasks would be ~100x.
			expect(large.observe).toBeLessThan(small.observe * 30 + 10);
			expect(large.wire).toBeLessThan(small.wire * 30 + 10);
		},
	);
});

describe("a production-sized store: 400 done tasks, 20 open", () => {
	const WORKSPACES = 10;
	const folder = (n: number) => `/src/w${String(n % WORKSPACES)}/app`;
	const issueUrl = (n: number) =>
		`https://github.com/acme/app/issues/${String(n)}`;
	const pullUrl = (n: number) =>
		`https://github.com/acme/app/pull/${String(1000 + n)}`;
	/**
	 * The store as it piled up before done tasks left it: 400 done, each
	 * with an Issue, a pull request and a stopped agent in one of 10
	 * Workspaces; 20 open, 15 of them with a live agent; every link read.
	 */
	function production(done = 400, open = 20) {
		const at = 1_000_000;
		const tasks: Task[] = [];
		const live: LiveAgent[] = [
			{
				id: ORCH,
				name: "orchestrator",
				workspaceId: "w",
				workspaceLabel: "w",
				status: "idle",
				stopping: false,
			},
		];
		const items: ItemFacts[] = [];
		for (let id = 1; id <= done + open; id++) {
			const isDone = id <= done;
			const agent = agentId(id);
			tasks.push({
				id,
				title: `task ${String(id)}`,
				rev: 1,
				premiseRev: 1,
				links: [issueUrl(id), pullUrl(id)],
				agents: [
					{
						agentId: agent,
						name: `agent ${String(id)}`,
						kind: "claude",
						machine: "local",
						folder: folder(id),
						sessions: [`s${String(id)}`],
						boundAt: at,
						...(isDone ? { stoppedAt: at + id } : {}),
					},
				],
				createdAt: at,
				updatedAt: at + id,
				...(isDone ? { done: { at: at + id, note: "merged" } } : {}),
			});
			if (!isDone && id - done <= 15)
				live.push({
					id: agent,
					name: `agent ${String(id)}`,
					workspaceId: `ws${String(id % WORKSPACES)}`,
					workspaceLabel: `w${String(id % WORKSPACES)}`,
					status: id % 2 === 0 ? "working" : "idle",
					stopping: false,
				});
			items.push(
				{
					item: { repo: "acme/app", number: id, url: issueUrl(id) },
					kind: "issue",
					state: isDone ? "closed" : "open",
					assignedToMe: true,
					projects: [{ project: "acme/7", lane: isDone ? "Done" : "Todo" }],
				},
				{
					item: { repo: "acme/app", number: 1000 + id, url: pullUrl(id) },
					kind: "pr",
					state: isDone ? "merged" : "open",
					assignedToMe: true,
					projects: [],
					pull: {
						number: 1000 + id,
						url: pullUrl(id),
						review: "approved",
						unresolved: 0,
						state: isDone ? "merged" : "open",
						checks: "passing",
					},
				},
			);
		}
		// Open tasks chained after the last done ones: an edge into a done
		// predecessor, satisfied.
		const edges = Array.from({ length: open }, (_, n) => ({
			from: taskRef(done - n),
			to: taskRef(done + 1 + n),
		}));
		const store = TaskStore.inMemory({
			...EMPTY_TASKS,
			nextTask: done + open + 1,
			tasks,
			edges,
		});
		const decisions = DecisionLog.inMemory();
		const reads = { agents: 0, folders: 0 };
		const clock = { now: at + 10_000 };
		const service = new OrchestratorService({
			store,
			decisions,
			agents: () => {
				reads.agents += 1;
				return live;
			},
			workspaceAt: (machine, path) => {
				reads.folders += 1;
				const n = /\/w(\d+)\//u.exec(path)?.[1];
				return machine === "local" && n !== undefined ? `ws${n}` : undefined;
			},
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				events: ["*"],
				event_prompt: "{EVENT}",
				auto_off: { ...DEFAULT_AUTO_OFF, enabled: false },
			}),
			startProblem: () => undefined,
			deliver: () => undefined,
			busy: () => false,
			acknowledged: () => undefined,
			publish: () => undefined,
			personMessage: () => Promise.resolve({}),
			invariant: () => ({
				items,
				agents: live.map((agent) => ({
					id: agent.id,
					name: agent.name,
					ws: agent.workspaceLabel,
					workspaceId: agent.workspaceId,
					managed: true,
					status: agent.status,
					stopping: agent.stopping,
				})),
			}),
			runWaitCommand: () => ({
				exit: new Promise(() => undefined),
				cancel: () => undefined,
			}),
			now: () => clock.now,
			startQueued: () => new Promise(() => undefined),
			mode: "full",
		});
		service.assign(ORCH);
		service.observe();
		return { service, agents: live, reads, clock, store, decisions };
	}

	const timeOf = (run: ReturnType<typeof production>) => {
		project(run, 5);
		const { ms } = project(run, 40);
		const at = performance.now();
		for (let n = 0; n < 40; n++) run.service.wire();
		return { observe: ms / 40, wire: (performance.now() - at) / 40 };
	};

	it(
		"done tasks leave the store on load; wire and observe cost what 20 open tasks cost",
		{ timeout: 120_000 },
		() => {
			const run = production();
			const small = timeOf(production(0, 20));
			const large = timeOf(run);
			report(
				`400 done + 20 open: observe ${large.observe.toFixed(2)} ms, wire ${large.wire.toFixed(2)} ms (20 open alone: ${small.observe.toFixed(2)} / ${small.wire.toFixed(2)} ms); store holds ${String(run.store.tasks().length)}`,
			);
			// Held: the open ones, and the done ones an open task comes after.
			expect(
				run.store.tasks().filter((one) => one.done === undefined),
			).toHaveLength(20);
			expect(run.store.tasks().length).toBeLessThanOrEqual(40);
			// Every done one let go is in the log, whole, and read back by id.
			expect(run.service.tasksWithClosed()).toHaveLength(420);
			expect(run.store.task(3)?.done?.note).toBe("merged");
			// The board's recent history stays bounded.
			expect(run.service.wire().done.length).toBeLessThanOrEqual(30);
			// Generous: a slow CI runner, not a target.
			expect(large.wire).toBeLessThan(small.wire * 3 + 5);
			expect(large.observe).toBeLessThan(small.observe * 3 + 5);
			expect(large.wire).toBeLessThan(25);
		},
	);
});
