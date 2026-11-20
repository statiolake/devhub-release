import { describe, expect, it } from "vitest";
import { eventLine } from "./events.js";
import {
	eventOf,
	findItem,
	type InvariantInput,
	type PullFacts,
	InvariantWatch,
	itemLinkKey,
	readInvariant,
	type InvariantAgent,
	type InvariantTask,
	type ItemFacts,
	itemsByKey,
	laneStanding,
	parkedOnBoard,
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

	it("treats an Issue and its linked pull requests as one unit: a task linking either owns both", () => {
		const pr: ItemFacts = {
			item: { repo: "acme/app", number: 9, title: "fix", url: PR },
			kind: "pr",
			state: "open",
			assignedToMe: true,
			assignedVia: URL,
			linked: [URL],
			projects: [{ project: "acme/7", lane: "In Progress" }],
		};
		expect(
			clauses(
				readInvariant({
					items: [issue({ linked: [PR] }), pr],
					agents: [],
					tasks: [task({ links: [URL] })],
				}),
			).filter(([, clause]) => clause === "unowned"),
		).toEqual([]);
		expect(
			clauses(
				readInvariant({
					items: [issue({ linked: [PR] }), pr],
					agents: [],
					tasks: [task({ links: [PR] })],
				}),
			).filter(([, clause]) => clause === "unowned"),
		).toEqual([]);
	});

	it("asks for a task for an item of the population no open task links", () => {
		expect(
			clauses(readInvariant({ items: [issue()], agents: [], tasks: [] })),
		).toEqual([[`item ${URL}`, "unowned"]]);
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
			dispatch: () => undefined,
			now: () => 0,
		});
		watch.observe(reading);
		const [line] = watch.due().map((event) => eventLine(event, 0));
		expect(line).toMatch(
			/^\[task\.needs_handling\[not_blocked\]\] task=7「API整理」 ws=api — 担当 \(agent=a1b2c3d4:idle\) が止まった。実行できる。対応が必要 \(not_blocked\)。not_blocked: 担当 \(agent=a1b2c3d4\) が止まっていて、誰も進めていない。/u,
		);
		expect(line).toContain("解決: ");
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
			/^\[task\.needs_handling\[not_blocked,ci_failing,unresolved_comments,links_closed\]\] task=7/u,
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

	it("puts the lane hint on the not_blocked line, as an option only", () => {
		const reading = readInvariant({
			items: [issue({ lane: "Later" })],
			agents: [],
			tasks: [task()],
			quietLanes: [{ project: "acme/7", status: "Later" }],
		});
		const line = eventLine(eventOf(reading.needsAction[0]!), 0);
		expect(line).toContain("選択肢として task gate new --before 7");
		expect(line).toContain("静観ゲートを付けて待つ");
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
				dispatch: () => undefined,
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
	it("in saving, skips the retry: onset, then straight to the escalation", () => {
		const watch = new InvariantWatch({
			dispatch: () => undefined,
			now: () => 0,
		});
		watch.observe(readInvariant(withPull({ checks: "failing", head: "a" })));
		const line = watch.due()[0]!;
		expect(watch.ladder(line, false)).toBe("escalate");
		expect(watch.ladder(line, false)).toBeUndefined();
	});

	it("retries once, then escalates, then sends nothing until the state really changes", () => {
		const watch = new InvariantWatch({
			dispatch: () => undefined,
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
			dispatch: () => undefined,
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
			dispatch: () => undefined,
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
				dispatch: () => undefined,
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

describe("the person's quiet lanes", () => {
	const QUIET = [{ project: "acme/7", status: "ほぼ完了" }];
	const OTHER = "https://github.com/acme/app/issues/124";
	const other = (lane: string): ItemFacts => ({
		...issue({ lane }),
		item: { repo: "acme/app", number: 124, title: "別件", url: OTHER },
	});
	const pr = (overrides: Partial<ItemFacts> = {}): ItemFacts => ({
		item: { repo: "acme/app", number: 9, title: "API整理の PR", url: PR },
		kind: "pr",
		state: "open",
		assignedToMe: true,
		projects: [],
		...overrides,
	});
	const quietIssue = issue({ lane: "ほぼ完了" });

	it("exempts no card: one in a quiet lane with no task is item.unowned like any", () => {
		expect(
			clauses(
				readInvariant({
					items: [quietIssue],
					agents: [],
					tasks: [],
					quietLanes: QUIET,
				}),
			),
		).toEqual([[expect.stringContaining("123"), "unowned"]]);
	});

	it("matches a lane by its option's id when both have one (a rename keeps it), else by name", () => {
		const renamed: ItemFacts = {
			...issue(),
			projects: [{ project: "acme/7", lane: "もうすぐ", laneId: "opt-1" }],
		};
		expect(laneStanding(renamed, [{ ...QUIET[0]!, option: "opt-1" }])).toEqual({
			kind: "quiet",
			lane: "ほぼ完了",
		});
		expect(laneStanding(renamed, QUIET).kind).toBe("out");
	});

	describe("a task parked on the board, by the items it links that are on a Project", () => {
		const byKey = (items: readonly ItemFacts[]) => itemsByKey(items);
		const parked = (items: readonly ItemFacts[], links: readonly string[]) =>
			parkedOnBoard({ links }, byKey(items), QUIET);

		it("is parked with its Issue in one, its pull request on no Project passed over", () => {
			expect(parked([quietIssue, pr()], [URL, PR])).toEqual({
				items: [URL],
				lanes: ["ほぼ完了"],
			});
			expect(
				parked([quietIssue, other("ほぼ完了")], [URL, OTHER])?.items,
			).toEqual([URL, OTHER]);
		});

		it("is not with another Project item in an active lane, unset, closed or not read", () => {
			expect(parked([quietIssue, other("In Progress")], [URL, OTHER])).toBe(
				undefined,
			);
			const unset: ItemFacts = {
				...other("x"),
				projects: [{ project: "acme/7", lane: null }],
			};
			expect(parked([quietIssue, unset], [URL, OTHER])).toBe(undefined);
			expect(
				parked(
					[quietIssue, { ...other("ほぼ完了"), state: "closed" }],
					[URL, OTHER],
				),
			).toBe(undefined);
			// Not read at all: it may well be on a Project.
			expect(parked([quietIssue], [URL, OTHER])).toBe(undefined);
			// Read, but its Projects not all given: not known to be on none.
			expect(
				parked([quietIssue, pr({ projectsPartial: true })], [URL, PR]),
			).toBe(undefined);
		});

		it("is never parked with no item on a Project", () => {
			expect(parked([pr()], [PR])).toBe(undefined);
		});

		it("gets the hint on its task.idle and task.idle lines: gate it with lane-left", () => {
			const read = (agents: InvariantAgent[]) =>
				readInvariant({
					items: [quietIssue, pr()],
					agents,
					tasks: [task({ links: [URL, PR], agents: agents.map((a) => a.id) })],
					quietLanes: QUIET,
				}).needsAction.find((one) => one.key === "task 7")?.breach;
			for (const breach of [read([agent({ status: "idle" })]), read([])]) {
				expect(breach?.detail).toContain(
					"リンクしたカードがすべて静観レーン (ほぼ完了) にある",
				);
				expect(breach?.detail).toContain(
					"task gate new --before 7 --until lane-left:acme/app#123 で静観ゲートを付けて待つ",
				);
			}
			// Not parked: no hint.
			expect(
				readInvariant({
					items: [issue()],
					agents: [],
					tasks: [task({ agents: [] })],
					quietLanes: QUIET,
				}).needsAction.find((one) => one.key === "task 7")?.breach.detail,
			).not.toContain("静観レーン");
		});
	});
});
