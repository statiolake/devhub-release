import { describe, expect, it } from "vitest";
import { eventLine } from "./events.js";
import {
	findItem,
	InvariantWatch,
	itemLinkKey,
	readInvariant,
	type InvariantAgent,
	type InvariantTask,
	type ItemFacts,
} from "./invariant.js";

const URL = "https://github.com/acme/app/issues/123";
const PR = "https://github.com/acme/app/pull/9";
const AGENT = "a1b2c3d4-0000";

function issue(
	overrides: Partial<ItemFacts> & { lane?: string } = {},
): ItemFacts {
	const { lane = "In Progress", ...rest } = overrides;
	return {
		item: { repo: "acme/app", number: 123, title: "API整理", url: URL },
		kind: "issue",
		state: "open",
		assignedToMe: true,
		projects: [{ project: "acme/7", lane }],
		...rest,
	};
}

function agent(overrides: Partial<InvariantAgent> = {}): InvariantAgent {
	return {
		id: AGENT,
		name: "API fix",
		ws: "api",
		workspaceId: "w1",
		managed: true,
		status: "working",
		stopping: false,
		...overrides,
	};
}

function task(overrides: Partial<InvariantTask> = {}): InvariantTask {
	return {
		id: 7,
		title: "API整理",
		status: "in_progress",
		links: [URL],
		agents: [AGENT],
		escalations: [],
		...overrides,
	};
}

const clauses = (reading: ReturnType<typeof readInvariant>) =>
	reading.needsAction.map((one) => [one.key, one.breach.clause]);

describe("the invariant, about tasks", () => {
	it("is held by a 処理中 task one of whose agents works, a 回答待ち one, a 待機 one", () => {
		for (const tasks of [
			[task()],
			[task({ status: "answer", escalations: [3] })],
			[task({ status: "waiting" })],
		])
			expect(
				clauses(
					readInvariant({
						items: [issue()],
						agents: [
							agent({
								status: tasks[0]!.status === "in_progress" ? "working" : "idle",
							}),
						],
						tasks,
					}),
				),
			).toEqual([]);
	});

	it("flags a 処理中 task nobody moves: idle with its agents stopped, no_agent with none open", () => {
		expect(
			clauses(
				readInvariant({
					items: [issue()],
					agents: [agent({ status: "idle" })],
					tasks: [task()],
				}),
			),
		).toEqual([["task 7", "idle"]]);
		expect(
			clauses(readInvariant({ items: [issue()], agents: [], tasks: [task()] })),
		).toEqual([["task 7", "no_agent"]]);
		// A stopping agent is not at work.
		expect(
			clauses(
				readInvariant({
					items: [],
					agents: [agent({ stopping: true })],
					tasks: [task({ links: [] })],
				}),
			),
		).toEqual([["task 7", "idle"]]);
	});

	it("asks for a task for a managed agent on none, whatever it does, and leaves the person's agents alone", () => {
		expect(
			clauses(readInvariant({ items: [], agents: [agent()], tasks: [] })),
		).toEqual([[`agent ${AGENT}`, "no_task"]]);
		expect(
			clauses(
				readInvariant({
					items: [],
					agents: [agent({ managed: false })],
					tasks: [],
				}),
			),
		).toEqual([]);
	});

	it("asks for a task for an item of the population no open task links", () => {
		expect(
			clauses(readInvariant({ items: [issue()], agents: [], tasks: [] })),
		).toEqual([[`item ${URL}`, "no_task"]]);
		// Linked by a task (any link spelling of it): settled as the task is.
		expect(
			clauses(
				readInvariant({
					items: [issue()],
					agents: [agent()],
					tasks: [task({ links: [`${URL}#issuecomment-1`] })],
				}),
			),
		).toEqual([]);
		// Outside the population: closed, not mine, on no Project.
		for (const outside of [
			issue({ state: "closed" }),
			issue({ assignedToMe: false }),
			issue({ projects: [] }),
		])
			expect(
				clauses(readInvariant({ items: [outside], agents: [], tasks: [] })),
			).toEqual([]);
		// The person's own: an unmanaged agent started on it.
		expect(
			clauses(
				readInvariant({
					items: [issue()],
					agents: [agent({ managed: false, issue: URL })],
					tasks: [],
				}),
			),
		).toEqual([]);
	});

	it("says no item while the population is not known, and still holds tasks and agents", () => {
		const reading = readInvariant({
			items: undefined,
			agents: [agent({ status: "idle" })],
			tasks: [task()],
		});
		expect(reading.known).toBe(false);
		expect(clauses(reading)).toEqual([["task 7", "idle"]]);
	});

	it("reads each agent's task and its standing", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" }), agent({ id: "zz-9", managed: true })],
			tasks: [task()],
		});
		expect(reading.agents.get(AGENT)).toEqual({
			settled: false,
			task: 7,
			taskBreach: { clause: "idle" },
		});
		expect(reading.agents.get("zz-9")).toEqual({
			settled: false,
			breach: { clause: "no_task" },
		});
		expect(reading.tasks.get(7)).toEqual({ clause: "idle" });
		expect(findItem(reading, "acme/app#123")?.tasks).toEqual([7]);
		expect(findItem(reading, URL)?.inPopulation).toBe(true);
	});

	it("names a task's line by its id and title, never its state", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [task()],
		});
		const watch = new InvariantWatch({
			dispatch: () => undefined,
			now: () => 0,
		});
		watch.observe(reading);
		expect(watch.due().map((event) => eventLine(event, 0))).toEqual([
			"[needs_action] task=7「API整理」 ws=api — idle",
		]);
	});
});

describe("a 待機 task: waiting in the plan", () => {
	it("is settled: it is never the subject nudged, whatever its links do", () => {
		const waiting = task({ status: "waiting", links: [PR] });
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [waiting],
		});
		expect(reading.tasks.get(7)).toBeUndefined();
	});
});

describe("the plan's subjects", () => {
	it("are each a line of their own, named by node, clause and detail", () => {
		const watch = new InvariantWatch({
			dispatch: () => undefined,
			now: () => 0,
		});
		watch.observe(
			readInvariant({
				items: [],
				agents: [],
				tasks: [],
				plan: [
					{
						key: "t3 unplaced",
						node: "t3",
						title: "UI",
						breach: { clause: "unplaced", detail: "期限がない" },
					},
					{
						key: "g2 stalled",
						node: "g2",
						breach: { clause: "stalled", detail: "task=4 が待っている" },
					},
				],
			}),
		);
		expect(watch.due().map((event) => eventLine(event, 0))).toEqual([
			"[needs_action] task=3「UI」 — unplaced: 期限がない",
			"[needs_action] gate=2 — stalled: task=4 が待っている",
		]);
		expect(watch.needsAction().map((one) => [one.kind, one.subject])).toEqual([
			["plan", "plan t3 unplaced"],
			["plan", "plan g2 stalled"],
		]);
	});
});

describe("the watch's edge", () => {
	it("moves when the subject re-enters or its clause changes, not when its facts move", () => {
		const clock = { now: 5 };
		const watch = new InvariantWatch({
			dispatch: () => undefined,
			now: () => clock.now,
		});
		const read = (status: string, checks: "passing" | "failing") =>
			readInvariant({
				items: [
					issue({
						pull: {
							number: 9,
							state: "open",
							review: "none",
							unresolved: 0,
							checks,
						},
					}),
				],
				agents: [agent({ status })],
				tasks: [task()],
			});
		watch.observe(read("idle", "passing"));
		const line = watch.due()[0]!;
		const first = watch.edge(line);
		expect(first).toBe("5 idle");
		watch.observe(read("idle", "passing"));
		expect(watch.edge(line)).toBe(first);
		// Its checks failing is status's, not an edge.
		watch.observe(read("idle", "failing"));
		expect(watch.edge(line)).toBe(first);
		watch.observe(read("working", "failing"));
		expect(watch.edge(line)).toBeUndefined();
		// Back: since moved, a new edge.
		clock.now = 9;
		watch.observe(read("idle", "failing"));
		expect(watch.edge(line)).toBe("9 idle");
	});
});

describe("an item link's key", () => {
	it("is the item's URL without what follows its number; other links have none", () => {
		expect(itemLinkKey(`${PR}/files#diff`)).toBe(PR);
		expect(itemLinkKey("https://notion.so/page")).toBeUndefined();
		expect(itemLinkKey("devhub:agent/abcd")).toBeUndefined();
	});
});
