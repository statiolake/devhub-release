import { describe, expect, it } from "vitest";
import { eventLine } from "./events.js";
import {
	eventOf,
	findItem,
	type InvariantInput,
	type PullFacts,
	InvariantWatch,
	itemLinkKey,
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

	it("flags a task in 放置 as one kind, idle — its agents stopped or none open", () => {
		expect(
			clauses(
				readInvariant({
					items: [issue()],
					agents: [agent({ status: "idle" })],
					tasks: [task()],
				}),
			),
		).toEqual([["task 7", "needs_handling"]]);
		expect(
			clauses(readInvariant({ items: [issue()], agents: [], tasks: [task()] })),
		).toEqual([["task 7", "needs_handling"]]);
		// A stopping agent is not at work.
		expect(
			clauses(
				readInvariant({
					items: [],
					agents: [agent({ stopping: true })],
					tasks: [task({ links: [] })],
				}),
			),
		).toEqual([["task 7", "needs_handling"]]);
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

	it("says no item while the population is not known, and still holds tasks and agents", () => {
		const reading = readInvariant({
			items: undefined,
			agents: [agent({ status: "idle" })],
			tasks: [task()],
		});
		expect(reading.known).toBe(false);
		expect(clauses(reading)).toEqual([["task 7", "needs_handling"]]);
	});

	it("reads each agent's task and its standing", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" }), agent({ id: "zz-9", managed: true })],
			tasks: [task()],
		});
		expect(reading.agents.get(AGENT)).toMatchObject({
			settled: false,
			task: 7,
			taskBreach: { clause: "needs_handling" },
		});
		expect(reading.agents.get("zz-9")).toMatchObject({
			settled: false,
			breach: { clause: "untasked" },
		});
		expect(reading.tasks.get(7)).toMatchObject({ clause: "needs_handling" });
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
			now: () => 0,
		});
		watch.observe(reading);
		const [line] = watch.due().map((event) => eventLine(event, 0));
		expect(line).toMatch(
			/^\[task\.needs_handling\[not_blocked\]\] %7「API整理」 ws=api — 担当 \(agent=a1b2c3d4:idle\) が止まった。実行できる。対応が必要 \(not_blocked\)。not_blocked: 担当 \(agent=a1b2c3d4\) が止まっていて、誰も進めていない。/u,
		);
		expect(line).toContain("解決: ");
	});
});

describe("a task whose cards are all closed", () => {
	it("is no hold: not_blocked, telling its member to raise the completion report", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [
				task({
					cards: {
						laneSet: [URL],
						classes: new Map([[URL, "closed" as const]]),
						state: { kind: "closed" },
					},
				}),
			],
		});
		const watch = new InvariantWatch({
			now: () => 0,
		});
		watch.observe(reading);
		const [line] = watch.due().map((event) => eventLine(event, 0));
		expect(line).toMatch(/^\[task\.needs_handling\[not_blocked/u);
		expect(line).toContain(
			"not_blocked: カードがすべて閉じたが未完了。担当 (agent=a1b2c3d4) に完了報告 (escalation new --review) を上げさせる",
		);
	});
});

describe("an open pull request under a closed Issue", () => {
	const line = (state: { kind: "closed" } | { kind: "workable" }) => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [
				task({
					cards: {
						laneSet: [URL],
						classes: new Map([[URL, "closed" as const]]),
						state,
						orphans: [{ pr: "acme/app#5", issue: "acme/app#123" }],
					},
				}),
			],
		});
		const watch = new InvariantWatch({
			now: () => 0,
		});
		watch.observe(reading);
		return watch.due().map((event) => eventLine(event, 0))[0]!;
	};

	it("is said instead of the completion report when every root is closed", () => {
		const said = line({ kind: "closed" });
		expect(said).toMatch(
			/^\[task\.needs_handling\[pr_under_closed_issue\]\] %7/u,
		);
		expect(said).toContain(
			"pr_under_closed_issue: 閉じた Issue の下に開いた PR がある (PR acme/app#5 (Issue acme/app#123))",
		);
		expect(said).not.toContain("完了報告 (escalation new --review)");
	});

	it("is said beside not_blocked otherwise", () => {
		expect(line({ kind: "workable" })).toMatch(
			/^\[task\.needs_handling\[not_blocked,pr_under_closed_issue\]\]/u,
		);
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

/** A task with its agent's pull request, as the watch reads it. */
function withPull(
	pull: Partial<PullFacts>,
	overrides: Partial<InvariantTask> = {},
	status = "idle",
): InvariantInput {
	return {
		items: [],
		agents: [
			agent({
				status,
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
		tasks: [task({ links: [], ...overrides })],
	};
}

const reasonsOf = (reading: ReturnType<typeof readInvariant>) =>
	reading.needsAction.map((one) => one.breach.reasons);

describe("task.needs_handling: one state, every reason that holds", () => {
	it("lists every reason in one line, with its causes and what resolves each", () => {
		const reading = readInvariant(
			withPull(
				{ checks: "failing", head: "abc1234def", unresolved: 2 },
				{ linksClosed: "PR acme/app#1 がマージされた" },
			),
		);
		expect(reasonsOf(reading)).toEqual([
			["not_blocked", "ci_failing", "unresolved_comments", "links_closed"],
		]);
		const line = eventLine(eventOf(reading.needsAction[0]!), 0);
		expect(line).toMatch(
			/^\[task\.needs_handling\[not_blocked,ci_failing,unresolved_comments,links_closed\]\] %7/u,
		);
		expect(line).toContain("head abc1234");
		expect(line).toContain(`${PR}: 2 件`);
		for (const reason of [
			"not_blocked:",
			"ci_failing:",
			"unresolved_comments:",
			"links_closed:",
		])
			expect(line).toContain(reason);
		expect(line.match(/解決: /gu)?.length).toBe(4);
	});

	it("exempts only not_blocked behind a gate or with an escalation open: the PR and gate reasons still hold", () => {
		for (const overrides of [
			{ status: "waiting" as const },
			{ status: "answer" as const, escalations: [3] },
		]) {
			expect(
				reasonsOf(readInvariant(withPull({ checks: "passing" }, overrides))),
			).toEqual([]);
			expect(
				reasonsOf(
					readInvariant(
						withPull({ checks: "failing", unresolved: 1 }, overrides),
					),
				),
			).toEqual([["ci_failing", "unresolved_comments"]]);
			expect(
				reasonsOf(
					readInvariant(
						withPull(
							{},
							{
								...overrides,
								overdueGates: [{ id: 4, detail: "解決: gate=4 が満たされる" }],
							},
						),
					),
				),
			).toEqual([["gate_overdue"]]);
		}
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

describe("the watch: said once per onset, again only on a real change", () => {
	const watchOf = () => {
		const clock = { now: 5 };
		return {
			clock,
			watch: new InvariantWatch({
				now: () => clock.now,
			}),
		};
	};

	it("never re-fires the same failing head; a new failing head, or a new run that fails, does", () => {
		const { watch } = watchOf();
		watch.observe(
			readInvariant(withPull({ checks: "failing", head: "a" }, {}, "working")),
		);
		const line = watch.due()[0]!;
		const first = watch.edge(line);
		for (let i = 0; i < 3; i++) {
			watch.observe(
				readInvariant(
					withPull({ checks: "failing", head: "a" }, {}, "working"),
				),
			);
			expect(watch.edge(line)).toBe(first);
		}
		// A new head that fails: a new onset.
		watch.observe(
			readInvariant(withPull({ checks: "failing", head: "b" }, {}, "working")),
		);
		const second = watch.edge(line);
		expect(second).not.toBe(first);
		// A run on it (pending: not failing), then it fails again: new.
		watch.observe(
			readInvariant(withPull({ checks: "pending", head: "b" }, {}, "working")),
		);
		expect(watch.edge(line)).toBeUndefined();
		watch.observe(
			readInvariant(withPull({ checks: "failing", head: "b" }, {}, "working")),
		);
		expect(watch.edge(line)).toBeDefined();
	});

	it("re-fires when the unresolved count grows, not when it shrinks", () => {
		const { watch } = watchOf();
		const read = (unresolved: number) =>
			readInvariant(withPull({ unresolved }, {}, "working"));
		watch.observe(read(2));
		const line = watch.due()[0]!;
		const first = watch.edge(line);
		watch.observe(read(1));
		expect(watch.edge(line)).toBe(first);
		watch.observe(read(2));
		expect(watch.edge(line)).toBe(first);
		watch.observe(read(3));
		expect(watch.edge(line)).not.toBe(first);
	});

	it("re-fires a reason that clears and comes back, not one that only goes", () => {
		const { watch } = watchOf();
		watch.observe(readInvariant(withPull({ checks: "failing", head: "a" })));
		const line = watch.due()[0]!;
		const first = watch.edge(line);
		// The agent works: not_blocked goes, ci_failing stays — no new edge.
		watch.observe(
			readInvariant(withPull({ checks: "failing", head: "a" }, {}, "working")),
		);
		expect(watch.edge(line)).toBe(first);
		// It stops again: not_blocked is back — a new edge.
		watch.observe(readInvariant(withPull({ checks: "failing", head: "a" })));
		expect(watch.edge(line)).not.toBe(first);
	});
});

describe("the ladder: onset, one retry, one rule-based escalation, then nothing", () => {
	it("retries once, then escalates, then sends nothing until the state really changes", () => {
		const watch = new InvariantWatch({
			now: () => 0,
		});
		const read = (head: string) =>
			readInvariant(withPull({ checks: "failing", head }));
		watch.observe(read("a"));
		const line = watch.due()[0]!;
		const onset = watch.edge(line);
		expect(watch.ladder(line)).toBe("retry");
		expect(watch.due()[0]).toMatchObject({ retry: true });
		const retry = watch.edge(line);
		expect(retry).not.toBe(onset);
		expect(watch.ladder(line)).toBe("escalate");
		expect(watch.edge(line)).toBe(retry);
		expect(watch.ladder(line)).toBeUndefined();
		expect(watch.ladder(line)).toBeUndefined();
		// A real change: the ladder starts over, from a new onset.
		watch.observe(read("b"));
		expect(watch.due()[0]).not.toHaveProperty("retry");
		expect(watch.ladder(line)).toBe("retry");
	});

	it("does nothing while CI runs on the head: the outcome decides", () => {
		const watch = new InvariantWatch({
			now: () => 0,
		});
		watch.observe(
			readInvariant({
				...withPull({ unresolved: 1 }),
				agents: [
					agent({
						status: "idle",
						pull: {
							number: 9,
							url: PR,
							state: "open",
							review: "none",
							unresolved: 1,
							checks: "pending",
						},
					}),
				],
			}),
		);
		const line = watch.due()[0]!;
		expect(watch.subject(line)?.breach.inFlight).toContain("CI が実行中");
		expect(watch.ladder(line)).toBeUndefined();
		expect(watch.ladder(line)).toBeUndefined();
	});

	it("skips the retry while an escalation is open on the task: the person has it", () => {
		const watch = new InvariantWatch({
			now: () => 0,
		});
		watch.observe(
			readInvariant(
				withPull({ checks: "failing" }, { status: "answer", escalations: [4] }),
			),
		);
		const line = watch.due()[0]!;
		expect(watch.ladder(line)).toBeUndefined();
		expect(watch.ladder(line)).toBeUndefined();
	});

	it("bounds what one onset sends: at most the onset and one retry, whatever the passes", () => {
		// A property: any sequence of fruitless passes and same-state readings
		// gives at most two edges (deliveries) and one escalation per onset.
		for (let seed = 1; seed <= 200; seed++) {
			let x = seed;
			const rand = () => {
				x = (x * 1103515245 + 12345) % 2147483648;
				return x / 2147483648;
			};
			const watch = new InvariantWatch({
				now: () => 0,
			});
			const escalated = rand() < 0.3;
			const inFlight = rand() < 0.2;
			const read = () =>
				readInvariant(
					withPull(
						{
							checks: inFlight ? "pending" : "failing",
							head: "a",
							unresolved: inFlight ? 1 : 0,
						},
						escalated ? { status: "answer", escalations: [1] } : {},
					),
				);
			watch.observe(read());
			const line = watch.due()[0]!;
			const edges = new Set([watch.edge(line)]);
			let escalations = 0;
			for (let step = 0; step < 30; step++) {
				if (rand() < 0.5) watch.observe(read());
				if (watch.ladder(line) === "escalate") escalations += 1;
				edges.add(watch.edge(line));
			}
			expect(edges.size).toBeLessThanOrEqual(escalated || inFlight ? 1 : 2);
			expect(escalations).toBeLessThanOrEqual(escalated || inFlight ? 0 : 1);
		}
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
