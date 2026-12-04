import { describe, expect, it } from "vitest";
import {
	findItem,
	type InvariantInput,
	type PullFacts,
	InvariantWatch,
	itemLinkKey,
	refires,
	startRefusal,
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
		cardUrls: [URL],
		agents: [AGENT],
		escalations: [],
		...overrides,
	};
}

const clauses = (reading: ReturnType<typeof readInvariant>) =>
	reading.needsAction.map((one) => [one.key, one.breach.clause]);

describe("the invariant, about tasks", () => {
	it("says nothing of a task only its own loop drives: no state, no 放置 line", () => {
		for (const status of ["working", "idle"])
			expect(
				clauses(
					readInvariant({
						items: [issue()],
						agents: [agent({ status })],
						tasks: [task()],
					}),
				),
			).toEqual([]);
		expect(
			clauses(readInvariant({ items: [issue()], agents: [], tasks: [task()] })),
		).toEqual([]);
	});

	it("asks for a task for a managed agent on none, whatever it does, and leaves the person's agents alone", () => {
		expect(
			clauses(readInvariant({ items: [], agents: [agent()], tasks: [] })),
		).toEqual([[`agent ${AGENT}`, "untasked"]]);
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

	it("reads each agent's task and its standing, and each item's tasks", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" }), agent({ id: "zz-9", managed: true })],
			tasks: [task({ overdueGates: [{ id: 3, detail: "ゲートを動かす" }] })],
		});
		expect(reading.agents.get(AGENT)).toEqual({ settled: true, task: 7 });
		expect(reading.agents.get("zz-9")).toMatchObject({
			settled: false,
			breach: { clause: "untasked" },
		});
		expect(reading.leader.get(7)).toMatchObject({ reasons: ["gate_overdue"] });
		expect(findItem(reading, "acme/app#123")?.tasks).toEqual([7]);
		expect(findItem(reading, URL)?.inPopulation).toBe(true);
	});

	it("reads what a task needs the leader for as its rule kinds, never as a line", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [task({ overdueGates: [{ id: 3, detail: "ゲートを動かす" }] })],
		});
		const watch = new InvariantWatch({ now: () => 0 });
		watch.observe(reading);
		expect(watch.due()).toEqual([]);
		const leader = reading.leader.get(7)!;
		expect(leader.reasons).toEqual(["gate_overdue"]);
		expect(leader.onset).toContain(
			"前のゲートが予定を過ぎても満たされていない (gate=3)",
		);
		expect(leader.detail).toContain("gate_overdue gate=3: ゲートを動かす");
		expect(leader.marks).toMatchObject({ "gate_overdue g3": 1 });
	});

	it("exempts agent.untasked while the agent is an open escalation's contact", () => {
		expect(
			readInvariant({ items: [], agents: [agent()], tasks: [] }).needsAction,
		).toHaveLength(1);
		expect(
			readInvariant({
				items: [],
				agents: [agent({ escalated: true })],
				tasks: [],
			}).needsAction,
		).toEqual([]);
	});
});

/** A task with its agent's pull request, as the reading reads it. */
function withPull(
	pull: Partial<PullFacts>,
	overrides: Partial<InvariantTask> = {},
): InvariantInput {
	return {
		items: [],
		agents: [
			agent({
				status: "idle",
				pull: {
					number: 9,
					url: PR,
					state: "open",
					review: "none",
					unresolved: 0,
					checks: "passing",
					...pull,
				},
			}),
		],
		tasks: [task({ cardUrls: [URL, PR], ...overrides })],
	};
}

const observed = (reading: ReturnType<typeof readInvariant>) =>
	(reading.observations.get(7) ?? []).map((one) => [one.key, one.count]);

describe("a task's observations: what its member must hear (its events)", () => {
	it("says a failing check per head, and nothing while checks run on it", () => {
		expect(
			observed(readInvariant(withPull({ checks: "failing", head: "abc1234" }))),
		).toEqual([
			["ci_failing https://github.com/acme/app/pull/9@abc1234", undefined],
		]);
		expect(
			observed(readInvariant(withPull({ checks: "pending", head: "abc1234" }))),
		).toEqual([]);
		// Never a leader line: the member hears it.
		expect(
			readInvariant(withPull({ checks: "failing", head: "abc1234" }))
				.needsAction,
		).toEqual([]);
	});

	it("counts unresolved review threads, the count the mark", () => {
		expect(observed(readInvariant(withPull({ unresolved: 3 })))).toEqual([
			["review_comments https://github.com/acme/app/pull/9", 3],
		]);
	});

	it("says an open pull request under a closed Issue", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [
				task({
					cards: {
						cardKeys: [URL],
						classes: new Map([[URL, "closed" as const]]),
						state: { kind: "closed" },
						orphans: [{ pr: "acme/app#5", issue: "acme/app#123" }],
					},
				}),
			],
		});
		expect(observed(reading)).toEqual([
			["pr_under_closed_issue acme/app#5 acme/app#123", undefined],
		]);
		expect(reading.observations.get(7)?.[0]?.text).toContain("acme/app#5");
	});

	it("says a card's comments by their count, quiet when DevHub's side wrote the last", () => {
		const commented = (devhub: boolean) =>
			readInvariant({
				items: [
					issue({
						comments: {
							count: 4,
							last: { author: "carol", excerpt: "質問です", devhub },
						},
					}),
				],
				agents: [],
				tasks: [task()],
			}).observations.get(7)!;
		expect(commented(false)).toEqual([
			expect.objectContaining({
				key: "comment https://github.com/acme/app/issues/123",
				count: 4,
			}),
		]);
		expect(commented(false)[0]!.quiet).toBeUndefined();
		expect(commented(true)[0]!.quiet).toBe(true);
	});
});

describe("a task's rule kinds: raised again only on a real change of their marks", () => {
	const marks = (ids: number[]) =>
		readInvariant({
			items: [],
			agents: [],
			tasks: [
				task({
					overdueGates: ids.map((id) => ({ id, detail: "…" })),
				}),
			],
		}).leader.get(7)!.marks;

	it("moves on a new mark (another overdue gate), never on the same one, nor on one that only goes", () => {
		expect(refires(marks([1]), marks([1]))).toBe(false);
		expect(refires(marks([1]), marks([1, 2]))).toBe(true);
		expect(refires(marks([1, 2]), marks([1]))).toBe(false);
	});

	it("has no ladder: nothing re-sends a line on its own", () => {
		const watch = new InvariantWatch({ now: () => 5 });
		expect(
			(watch as unknown as Record<string, unknown>)["ladder"],
		).toBeUndefined();
	});
});

describe("an item link's key", () => {
	it("is the item's URL without what follows its number; other links have none", () => {
		expect(itemLinkKey(`${PR}/files#diff`)).toBe(PR);
		expect(itemLinkKey("https://notion.so/page")).toBeUndefined();
		expect(itemLinkKey("devhub:agent/abcd")).toBeUndefined();
	});
});

describe("startRefusal: one agent per item", () => {
	const item = { owner: "o", repository: "r", number: 7 };
	const on = (url: string) => ({ name: "Claude 7", meta: { issue: url } });

	it("names the agent already on the item, whichever kind of URL it carries", () => {
		for (const url of [
			"https://github.com/o/r/issues/7",
			"https://github.com/O/R/pull/7",
		])
			expect(startRefusal([on(url)], item)).toBe(
				"o/r#7 already has an agent (Claude 7). Go to it, or stop it first.",
			);
	});

	it("is silent for other items, agents with no link, and nobody", () => {
		expect(startRefusal([], item)).toBeUndefined();
		expect(
			startRefusal(
				[{ name: "a" }, on("https://github.com/o/r/issues/8")],
				item,
			),
		).toBeUndefined();
		expect(
			startRefusal([on("https://github.com/o/other/issues/7")], item),
		).toBeUndefined();
	});
});
