import { describe, expect, it } from "vitest";
import {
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
			tasks: [task({ blockedNoGate: true })],
		});
		expect(reading.agents.get(AGENT)).toEqual({ settled: true, task: 7 });
		expect(reading.agents.get("zz-9")).toMatchObject({
			settled: false,
			breach: { clause: "untasked" },
		});
		expect(reading.leader.get(7)).toMatchObject({
			reasons: ["wait_unrecorded"],
		});
		expect(findItem(reading, "acme/app#123")?.tasks).toEqual([7]);
		expect(findItem(reading, URL)?.inPopulation).toBe(true);
	});

	it("reads what a task needs the leader for as its rule kinds, never as a line", () => {
		const reading = readInvariant({
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [task({ blockedNoGate: true })],
		});
		const watch = new InvariantWatch({ now: () => 0 });
		watch.observe(reading);
		expect(watch.needsAction()).toEqual([]);
		const leader = reading.leader.get(7)!;
		expect(leader.reasons).toEqual(["wait_unrecorded"]);
		expect(leader.onset).toContain("待つものが記録されていません");
		// The fact alone: what to do is the leader's charter's.
		expect(leader.detail).not.toMatch(/task gate new|してください/u);
		expect(leader.marks).toMatchObject({ wait_unrecorded: 1 });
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
					awaiting: 0,
					checks: "passing",
					...pull,
				},
			}),
		],
		tasks: [task({ cardUrls: [URL, PR], ...overrides })],
	};
}

const observed = (reading: ReturnType<typeof readInvariant>) =>
	(reading.observations.get(7)?.seen ?? []).map((one) => [
		`${one.subject}: ${one.kind} ${one.marks}`,
		one.count,
	]);

describe("what a task's rules could not read now: unread is not false", () => {
	const ISSUE_KEY = "https://github.com/acme/app/issues/123";
	const PR_KEY = "https://github.com/acme/app/pull/9";
	const unreadOf = (input: InvariantInput) =>
		readInvariant(input).observations.get(7)!.notRead;
	const row = (kind: string, marks: string) =>
		({ subject: "task 7", kind, marks }) as Parameters<
			ReturnType<typeof unreadOf>
		>[0];
	const pullItem = (over: Partial<ItemFacts> = {}): ItemFacts => ({
		item: { repo: "acme/app", number: 9, title: "fix", url: PR },
		kind: "pr",
		state: "open",
		assignedToMe: true,
		projects: [],
		pull: {
			number: 9,
			url: PR,
			state: "open",
			review: "none",
			unresolved: 0,
			awaiting: 0,
			checks: "passing",
		},
		comments: { count: 0 },
		asked: null,
		conflict: false,
		...over,
	});
	const readIssue = issue({ comments: { count: 0 }, asked: null });

	it("reads everything of cards read in full: nothing stands unread", () => {
		const unread = unreadOf({
			items: [readIssue, pullItem()],
			agents: [],
			tasks: [task({ cardUrls: [URL, PR] })],
		});
		for (const one of [
			row("ci_failing", `${PR_KEY}@abc1234`),
			row("review_comments", PR_KEY),
			row("comment", ISSUE_KEY),
			row("mention", `${ISSUE_KEY}@2026-12-01T00:00:00Z`),
			row("conflict", PR_KEY),
			row("pr_closed", `${PR_KEY} closed`),
			row("pr_under_closed_issue", "acme/app#9 acme/app#123"),
		])
			expect(unread(one), one.kind).toBe(false);
	});

	it("a card not read: every row about it stands, and which pull requests stand under a closed Issue", () => {
		const unread = unreadOf({
			items: [readIssue],
			agents: [],
			tasks: [task({ cardUrls: [URL, PR] })],
		});
		expect(unread(row("ci_failing", `${PR_KEY}@abc1234`))).toBe(true);
		expect(unread(row("conflict", PR_KEY))).toBe(true);
		expect(unread(row("pr_closed", `${PR_KEY} closed`))).toBe(true);
		expect(unread(row("pr_under_closed_issue", "acme/app#9 x"))).toBe(true);
		// The Issue read: its rows are read.
		expect(unread(row("comment", ISSUE_KEY))).toBe(false);
	});

	it("a pull request's details not read: its checks and threads stand, not passing nor none", () => {
		const {
			review: _r,
			unresolved: _u,
			awaiting: _a,
			checks: _c,
			...known
		} = pullItem().pull!;
		const unread = unreadOf({
			items: [readIssue, pullItem({ pull: known })],
			agents: [],
			tasks: [task({ cardUrls: [URL, PR] })],
		});
		expect(unread(row("ci_failing", `${PR_KEY}@abc1234`))).toBe(true);
		expect(unread(row("review_comments", PR_KEY))).toBe(true);
		// What was read of it still is.
		expect(unread(row("conflict", PR_KEY))).toBe(false);
		expect(unread(row("pr_closed", `${PR_KEY} closed`))).toBe(false);
	});

	it("says once that every card of an open task is closed, as the fact; one still open or not read says nothing of it (statiolake/project-items#249)", () => {
		const closedIssue = issue({
			state: "closed",
			comments: { count: 0 },
			asked: null,
		});
		const merged = pullItem({
			state: "merged",
			pull: { ...pullItem().pull!, state: "merged" },
		});
		const closedOf = (items: ItemFacts[]) => {
			const reading = readInvariant({
				items,
				agents: [],
				tasks: [task({ cardUrls: [URL, PR] })],
			}).observations.get(7)!;
			return {
				seen: reading.seen.filter((one) => one.kind === "cards_closed"),
				notRead: reading.notRead,
			};
		};
		const all = closedOf([closedIssue, merged]);
		expect(all.seen).toHaveLength(1);
		expect(all.seen[0]!.marks).toBe(`${ISSUE_KEY} closed,${PR_KEY} merged`);
		expect(all.seen[0]!.text).toBe(
			`タスクのカードがすべて閉じましたが、タスクは開いたままです: Issue ${URL} (クローズ済み)、PR ${PR} (マージ済み)`,
		);
		// The Issue open (the pull request's merge is `pr_closed`'s to say),
		// or the pull request open (`pr_under_closed_issue`'s): not this.
		expect(closedOf([readIssue, merged]).seen).toEqual([]);
		expect(closedOf([closedIssue, pullItem()]).seen).toEqual([]);
		// A card not read: not said, and a row of it stands (unread is not open).
		const partly = closedOf([closedIssue]);
		expect(partly.seen).toEqual([]);
		expect(partly.notRead(row("cards_closed", all.seen[0]!.marks))).toBe(true);
		expect(all.notRead(row("cards_closed", all.seen[0]!.marks))).toBe(false);
	});

	it("a merged or closed pull request: its checks, threads and conflict are read as none, so their rows go — never kept unread", () => {
		for (const state of ["merged", "closed"] as const) {
			const {
				review: _r,
				unresolved: _u,
				checks: _c,
				...known
			} = pullItem().pull!;
			const unread = unreadOf({
				items: [
					readIssue,
					pullItem({
						state: state === "merged" ? "merged" : "closed",
						pull: { ...known, state },
						conflict: undefined,
					}),
				],
				agents: [],
				tasks: [task({ cardUrls: [URL, PR] })],
			});
			expect(unread(row("ci_failing", `${PR_KEY}@abc1234`)), state).toBe(false);
			expect(unread(row("review_comments", PR_KEY)), state).toBe(false);
			expect(unread(row("conflict", PR_KEY)), state).toBe(false);
		}
	});

	it("a pull request the item says is merged, its details not read: its conflict is no gap", () => {
		const unread = unreadOf({
			items: [
				readIssue,
				pullItem({ state: "merged", pull: undefined, conflict: undefined }),
			],
			agents: [],
			tasks: [task({ cardUrls: [URL, PR] })],
		});
		expect(unread(row("conflict", PR_KEY))).toBe(false);
	});

	it("REST's signals not read: a card's comments, mention and conflict stand", () => {
		const unread = unreadOf({
			items: [
				issue(),
				pullItem({
					comments: undefined,
					asked: undefined,
					conflict: undefined,
				}),
			],
			agents: [],
			tasks: [task({ cardUrls: [URL, PR] })],
		});
		expect(unread(row("comment", ISSUE_KEY))).toBe(true);
		expect(unread(row("mention", `${ISSUE_KEY}@2026-12-01T00:00:00Z`))).toBe(
			true,
		);
		expect(unread(row("conflict", PR_KEY))).toBe(true);
		expect(unread(row("comment", PR_KEY))).toBe(true);
		// Not another card's.
		expect(
			unread(row("ci_failing", "https://github.com/acme/app/pull/90@abc")),
		).toBe(false);
	});
});

describe("a task's observations: what its member must hear (its rows to the member)", () => {
	it("says a failing check per head, and nothing while checks run on it", () => {
		expect(
			observed(readInvariant(withPull({ checks: "failing", head: "abc1234" }))),
		).toEqual([
			[
				"task 7: ci_failing https://github.com/acme/app/pull/9@abc1234",
				undefined,
			],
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

	it("counts the unresolved review threads whose last comment is not ours, the count the mark", () => {
		expect(
			observed(readInvariant(withPull({ unresolved: 3, awaiting: 2 }))),
		).toEqual([
			["task 7: review_comments https://github.com/acme/app/pull/9", 2],
		]);
		// Every thread answered by us: nothing waits on us.
		expect(
			observed(readInvariant(withPull({ unresolved: 3, awaiting: 0 }))),
		).toEqual([]);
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
			["task 7: pr_under_closed_issue acme/app#5 acme/app#123", undefined],
		]);
		expect(reading.observations.get(7)?.seen[0]?.text).toContain("acme/app#5");
	});

	it("says a card's comments by their count, quiet when DevHub's side or the person wrote the last", () => {
		const commented = (devhub: boolean, mine = false) =>
			readInvariant({
				items: [
					issue({
						comments: {
							count: 4,
							last: { author: "carol", excerpt: "質問です", devhub, mine },
						},
					}),
				],
				agents: [],
				tasks: [task()],
			}).observations.get(7)!.seen;
		expect(commented(false)).toEqual([
			expect.objectContaining({
				subject: "task 7",
				kind: "comment",
				marks: "https://github.com/acme/app/issues/123",
				count: 4,
			}),
		]);
		expect(commented(false)[0]!.quiet).toBeUndefined();
		expect(commented(true)[0]!.quiet).toBe(true);
		// The viewer's own: whoever typed it, the same author — said to nobody.
		expect(commented(false, true)[0]!.quiet).toBe(true);
	});
});

describe("the watch", () => {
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
