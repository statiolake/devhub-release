/*
 * The cost of a projection (`observe`) on a realistic board: the main
 * process runs it on every snapshot, so it must stay small and bounded —
 * no whole-snapshot rebuilds (`ports.agents` read a bounded number of
 * times, not once per task or per delivery), no plan per task.
 *
 * Nothing here reads a clock (wall-clock limits flake under load): cost
 * is the work counted — what the projection reads from the store
 * (`meter`: tasks and escalations handed out) and how often it reads the
 * live agents — compared between a small and a large board, so a
 * regression (an iteration over closed escalations, tasks × tasks) moves
 * the count, whatever the machine is doing.
 *
 * `DEVHUB_BOOK_PERF=1` prints the counts.
 */
import { describe, expect, it } from "vitest";
import {
	DEFAULT_AUTO_OFF,
	DEFAULT_ORCHESTRATOR,
} from "../../model/orchestratorSettings.js";
import {
	EMPTY_TASKS,
	type QueuedStart,
	type Task,
	type TasksFile,
} from "../../model/tasks.js";
import { taskRef } from "../../model/plan.js";
import { DecisionLog } from "./decisions.js";
import type { ItemFacts } from "./invariant.js";
import { admitOf } from "../../model/queueBook.js";
import { TaskStore } from "./taskStore.js";
import { OrchestratorService, type LiveAgent } from "./orchestratorService.js";

const ORCH = "orch-0000";
const agentId = (n: number) =>
	`${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;

/**
 * Count what is read from `store`: every task and escalation a reading
 * hands out (`tasks()`, `escalations()`, `escalationsOf()`, `file`), and
 * the calls made (`reads`; a lookup by id is one). Instance properties
 * shadow the methods, so the service's own calls are the ones counted.
 */
function meter(store: TaskStore) {
	const count = { visited: 0, reads: 0 };
	const wrap = <K extends "tasks" | "escalations" | "escalationsOf">(
		name: K,
	) => {
		const original = (
			store[name] as (...args: never[]) => readonly unknown[]
		).bind(store);
		Object.defineProperty(store, name, {
			value: (...args: never[]) => {
				const out = original(...args);
				count.reads += 1;
				count.visited += out.length;
				return out;
			},
		});
	};
	wrap("tasks");
	wrap("escalations");
	wrap("escalationsOf");
	const task = store.task.bind(store);
	Object.defineProperty(store, "task", {
		value: (id: number) => {
			count.reads += 1;
			return task(id);
		},
	});
	const file = Object.getOwnPropertyDescriptor(
		TaskStore.prototype,
		"file",
	)!.get!;
	Object.defineProperty(store, "file", {
		get: () => {
			const whole = file.call(store) as TasksFile;
			count.reads += 1;
			count.visited += whole.tasks.length + whole.escalations.length;
			return whole;
		},
	});
	return count;
}

function board(tasks: number) {
	const store = TaskStore.inMemory();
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
		store,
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
	return { service, agents, reads, clock, store, work: meter(store) };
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

/** `rounds` projections, an agent's status moving on each; the work they did. */
function project(
	run: {
		service: OrchestratorService;
		agents: LiveAgent[];
		reads: { agents: number };
		clock: { now: number };
		work: { visited: number; reads: number };
	},
	rounds: number,
) {
	const reads = run.reads.agents;
	const visited = run.work.visited;
	const storeReads = run.work.reads;
	for (let round = 0; round < rounds; round++) {
		const one = run.agents[1 + (round % (run.agents.length - 1))] as {
			status: string;
		};
		one.status = one.status === "working" ? "idle" : "working";
		run.clock.now += 1_000;
		run.service.observe();
	}
	return {
		reads: run.reads.agents - reads,
		/** Tasks and escalations the store handed out, per projection. */
		visited: (run.work.visited - visited) / rounds,
		storeReads: (run.work.reads - storeReads) / rounds,
	};
}

/** What `rounds` boards (`wire`) read from the store, per board. */
function wired(
	run: { service: OrchestratorService; work: { visited: number } },
	rounds: number,
) {
	const visited = run.work.visited;
	for (let n = 0; n < rounds; n++) run.service.wire();
	return (run.work.visited - visited) / rounds;
}

/** Per-projection work of `run` once settled: observe and wire. */
function costOf(run: Parameters<typeof project>[0]) {
	project(run, 5);
	const observe = project(run, 20);
	return {
		observe: observe.visited,
		wire: wired(run, 20),
		reads: observe.reads / 20,
	};
}

const report = (line: string) => {
	if (process.env["DEVHUB_BOOK_PERF"] === "1")
		console.log(`[book-perf] ${line}`);
};

describe("a projection's cost", () => {
	it("20 tasks, several agents, deliveries waiting: a projection reads the store a bounded number of times, not per task", () => {
		const run = board(20);
		const { observe, wire, reads } = costOf(run);
		const one = project(run, 20);
		report(
			`20 tasks: observe visits ${String(observe)}, wire ${String(wire)}, ${String(one.storeReads)} store reads, ports.agents ${String(reads)} per projection`,
		);
		// A handful of store readings per task (about 25 today), never per
		// task × task (400 and up).
		expect(one.storeReads).toBeLessThan(20 * 40);
		expect(observe).toBeGreaterThan(0); // the meter sees the work
		expect(observe).toBeLessThan(20 * 50);
	});

	it("50 tasks stay linear: the agents are read a bounded number of times, not once per task, and the store is read per task at most", () => {
		const small = board(20);
		const few = costOf(small);
		const run = board(50);
		const many = costOf(run);
		report(
			`50 tasks: observe visits ${String(many.observe)} (20: ${String(few.observe)}), ports.agents ${String(many.reads)} per projection`,
		);
		// The same handful with 50 tasks as with 20: never per task, per
		// handle or per delivery.
		expect(many.reads).toBeLessThan(40);
		expect(many.reads).toBeLessThan(few.reads + 6);
		// 2.5 times the tasks: linear is ~2.5x, tasks × tasks ~6x.
		expect(many.observe).toBeLessThan(few.observe * 4);
		expect(many.wire).toBeLessThan(few.wire * 4);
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
					).toBe(
						book.running.includes(task.id) || book.startQueue.includes(task.id),
					);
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

	it("a projection and a board with 300 closed escalations visit what they visit with none", () => {
		const bare = withHistory(20, 0);
		const many = withHistory(20, 300);
		// Closed ones are not kept at all.
		expect(many.store.escalations()).toHaveLength(0);
		const before = costOf(bare);
		const after = costOf(many);
		report(
			`20 tasks: observe visits ${String(before.observe)} → ${String(after.observe)}, wire ${String(before.wire)} → ${String(after.wire)} with 300 closed escalations`,
		);
		expect(before.observe).toBeGreaterThan(0);
		expect(after.observe).toBe(before.observe);
		expect(after.wire).toBe(before.wire);
	});

	it("10 → 60 tasks, each with escalations: near-linear, never tasks × tasks", () => {
		const small = costOf(withHistory(10, 20));
		const large = costOf(withHistory(60, 120));
		report(
			`observe visits 10 → 60 tasks: ${String(small.observe)} → ${String(large.observe)}; wire ${String(small.wire)} → ${String(large.wire)}`,
		);
		// Six times the tasks: linear is ~6x; tasks × tasks would be ~36x.
		expect(large.observe).toBeLessThan(small.observe * 12);
		expect(large.wire).toBeLessThan(small.wire * 12);
	});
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
		return {
			service,
			agents: live,
			reads,
			clock,
			store,
			decisions,
			work: meter(store),
		};
	}

	it("done tasks leave the store on load; wire and observe visit what 20 open tasks cost", () => {
		const run = production();
		const small = costOf(production(0, 20));
		const large = costOf(run);
		report(
			`400 done + 20 open: observe visits ${String(large.observe)}, wire ${String(large.wire)} (20 open alone: ${String(small.observe)} / ${String(small.wire)}); store holds ${String(run.store.tasks().length)}`,
		);
		// Held: exactly the open ones; a done one is finished and gone.
		expect(run.store.tasks()).toHaveLength(20);
		expect(run.store.task(3)).toBeUndefined();
		expect(run.store.wasFinished(3)).toBe(true);
		expect(small.observe).toBeGreaterThan(0);
		expect(large.wire).toBeLessThanOrEqual(small.wire * 1.5);
		expect(large.observe).toBeLessThanOrEqual(small.observe * 1.5);
	});
});
