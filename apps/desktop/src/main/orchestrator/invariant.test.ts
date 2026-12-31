import {
	conditionSaid,
	type RowKind,
	conditionOn,
	type MarksOf,
	marksText,
} from "../../model/condition.js";
import { taskSubject, subjectKey } from "../../model/subject.js";
import type { Task } from "../../model/tasks.js";
import { Plan, taskRef } from "../../model/plan.js";
import { aTask } from "../../model/taskMoment.testKit.js";
import { cardsRead, inWorkflow, NOTHING } from "./invariant.testKit.js";
import { anAgentId, aTaskId, aWorkspaceId } from "../../model/ids.testKit.js";
import { itemAt, knownItem, pullState } from "../../model/github.testKit.js";
import {
	linkedItem,
	type KnownItem,
	linkId,
	inPopulation,
} from "../../model/github.js";
import { subjectOf, turnSubjectKey } from "./events.js";
import { describe, expect, it } from "vitest";
import {
	findItem,
	type InvariantInput,
	startRefusal,
	readInvariant,
} from "./invariant.js";
import type { Agent } from "../../model/agent.js";
import { agentAs, type AgentSaid } from "../../model/agents.testKit.js";
import { InvariantWatch } from "./invariantWatch.js";

const URL = "https://github.com/acme/app/issues/123";
const PR = "https://github.com/acme/app/pull/9";
const AGENT = anAgentId("a1b2c3d4-0000");

function issue(
	overrides: Partial<KnownItem> & { lane?: string } = {},
): KnownItem {
	const { lane = "In Progress", ...rest } = overrides;
	return knownItem(URL, {
		title: "API整理",
		assignedToMe: true,
		boards: [{ ref: "acme/7", lane }],
		...rest,
	});
}

function agent(overrides: Partial<AgentSaid> = {}): Agent {
	return agentAs({
		id: AGENT,
		name: "API fix",
		workspaceId: aWorkspaceId("w1"),
		status: "working",
		...overrides,
	});
}

function task(overrides: Partial<Task> = {}): Task {
	return aTask({
		id: aTaskId(7),
		title: "API整理",
		issue: itemAt(URL),
		agents: [{ ...aTask().agents[0]!, agentId: AGENT }],
		memberId: AGENT,
		...overrides,
	});
}

/** By a workflow state of `work`, when one is given. */
const blocked =
	(work?: "waiting" | "deferred"): InvariantInput["cardsOf"] =>
	(one) =>
		cardsRead(one, {
			state: { kind: "blocked" },
			...(work === undefined
				? {}
				: {
						workflow: inWorkflow({
							kind: "matched",
							state: { name: "レビュー待ち", work, when: [] },
						}),
					}),
		});

const clauses = (reading: ReturnType<typeof readInvariant>) =>
	reading.needsAction.map((one) => [turnSubjectKey(subjectOf(one)), one.type]);

describe("the invariant, about tasks", () => {
	it("says nothing of a task only its own loop drives: no state, no 放置 line", () => {
		for (const status of ["working", "idle"] as const)
			expect(
				clauses(
					readInvariant({
						...NOTHING,
						items: [issue()],
						agents: [agent({ status })],
						tasks: [task()],
					}),
				),
			).toEqual([]);
		expect(
			clauses(
				readInvariant({
					...NOTHING,
					items: [issue()],
					agents: [],
					tasks: [task()],
				}),
			),
		).toEqual([]);
	});

	it("asks for a task for a managed agent on none, whatever it does, and leaves the person's agents alone", () => {
		expect(
			clauses(
				readInvariant({ ...NOTHING, items: [], agents: [agent()], tasks: [] }),
			),
		).toEqual([[`agent ${AGENT}`, "agent.untasked"]]);
		expect(
			clauses(
				readInvariant({
					...NOTHING,
					items: [],
					agents: [agent({ managed: false })],
					tasks: [],
				}),
			),
		).toEqual([]);
	});

	it("reads each agent's task and its standing, and each item's tasks", () => {
		const reading = readInvariant({
			...NOTHING,
			items: [issue()],
			agents: [
				agent({ status: "idle" }),
				agent({ id: anAgentId("zz-9"), managed: true }),
			],
			tasks: [task()],
			cardsOf: blocked(),
		});
		expect(reading.agents.get(AGENT)).toEqual({ taskId: aTaskId(7) });
		expect(reading.agents.get(anAgentId("zz-9"))).toMatchObject({
			needs: { type: "agent.untasked" },
		});
		expect(reading.leader.get(aTaskId(7))).toMatchObject({
			reasons: ["wait_unrecorded"],
		});
		expect(findItem(reading, "acme/app#123")?.taskIds).toEqual([aTaskId(7)]);
		expect(inPopulation(findItem(reading, URL)!.item)).toBe(true);
	});

	it("reads what a task needs the leader for as its rule kinds, never as a line", () => {
		const reading = readInvariant({
			...NOTHING,
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [task()],
			cardsOf: blocked(),
		});
		const watch = new InvariantWatch({ now: () => 0 });
		watch.observe(reading);
		expect(watch.reading.needsAction).toEqual([]);
		const leader = reading.leader.get(aTaskId(7))!;
		expect(leader.reasons).toEqual(["wait_unrecorded"]);
		expect(leader.onset).toContain("待つものが記録されていません");
		// The fact alone: what to do is the leader's charter's.
		expect(leader.detail).not.toMatch(/task gate new|してください/u);
		expect(leader.state).toBeUndefined();
	});

	it("a blocked task with nothing waited on is one, unless its state is put off, something is before it, or somebody works on it; nothing before GitHub is read", () => {
		const reasons = (over: Partial<InvariantInput>) =>
			readInvariant({
				...NOTHING,
				items: [issue()],
				agents: [],
				tasks: [task()],
				cardsOf: blocked("waiting"),
				...over,
			}).leader.get(aTaskId(7))?.reasons ?? [];
		expect(reasons({})).toEqual(["wait_unrecorded"]);
		expect(reasons({ cardsOf: blocked("deferred") })).toEqual([]);
		expect(reasons({ working: () => true })).toEqual([]);
		expect(reasons({ cardsReady: false })).toEqual([]);
		const before = { ...task(), id: aTaskId(6) };
		const plan = new Plan({
			tasks: [before, task()],
			gates: [],
			edges: [{ from: taskRef(before.id), to: taskRef(aTaskId(7)) }],
		});
		expect(reasons({ plan })).toEqual([]);
	});

	it("an Issue in no workflow state is one, with where it was read, but not while it is being put into a state", () => {
		const reading = (over: Partial<InvariantInput>) =>
			readInvariant({
				...NOTHING,
				items: [issue()],
				agents: [],
				tasks: [task()],
				cardsOf: (one) =>
					cardsRead(one, {
						workflow: inWorkflow({ kind: "unmatched" }),
					}),
				...over,
			}).leader.get(aTaskId(7));
		expect(reading({})).toMatchObject({
			reasons: ["workflow_unmatched"],
			detail: "(レーン Todo、担当者 なし)",
		});
		expect(reading({ entering: () => true })).toBeUndefined();
		expect(reading({ cardsReady: false })).toBeUndefined();
	});

	it("an agent a start holds is its task's already", () => {
		const reading = readInvariant({
			...NOTHING,
			items: [],
			agents: [agent({ id: anAgentId("zz-9") })],
			tasks: [task()],
			starting: new Map([[anAgentId("zz-9"), aTaskId(7)]]),
		});
		expect(reading.agents.get(anAgentId("zz-9"))).toEqual({
			taskId: aTaskId(7),
		});
	});

	it("exempts agent.untasked while the agent is an open escalation's contact", () => {
		expect(
			readInvariant({ ...NOTHING, items: [], agents: [agent()], tasks: [] })
				.needsAction,
		).toHaveLength(1);
		expect(
			readInvariant({
				...NOTHING,
				items: [],
				agents: [agent()],
				escalated: new Set([AGENT]),
				tasks: [],
			}).needsAction,
		).toEqual([]);
	});
});

/** Its agent's, as the reading reads it. */
function withPull(
	pull: Parameters<typeof pullState>[0],
	overrides: Partial<Task> = {},
	state: KnownItem["state"] = "open",
): InvariantInput {
	return {
		...NOTHING,
		items: [],
		agents: [agent({ status: "idle" })],
		pullOf: () =>
			knownItem(PR, {
				state,
				pull: pullState({ awaiting: 0, checks: "passing", ...pull }),
			}),
		tasks: [task({ pulls: [itemAt(PR)], ...overrides })],
	};
}

const observed = (reading: ReturnType<typeof readInvariant>) =>
	(reading.observations.get(aTaskId(7))?.seen ?? []).map((one) => [
		`${subjectKey(one.subject)}: ${conditionSaid(one)}`,
		one.count,
	]);

describe("what a task's rules could not read now: unread is not false", () => {
	const ISSUE_KEY = linkId("https://github.com/acme/app/issues/123");
	/** What a row is marked with of it. */
	const PR_KEY = linkId("https://github.com/acme/app/issues/9");
	const unreadOf = (input: InvariantInput) =>
		readInvariant(input).observations.get(aTaskId(7))!.notRead;
	const row = <K extends RowKind>(kind: K, marks: MarksOf[K]) =>
		conditionOn(taskSubject(aTaskId(7)), kind, marks);
	const pullItem = (over: Partial<KnownItem> = {}): KnownItem =>
		knownItem(PR, {
			title: "fix",
			assignedToMe: true,
			pull: pullState({ awaiting: 0, checks: "passing" }),
			comments: { count: 0 },
			asked: null,
			conflict: false,
			...over,
		});
	const readIssue = issue({ comments: { count: 0 }, asked: null });

	it("reads everything of cards read in full: nothing stands unread", () => {
		const unread = unreadOf({
			...NOTHING,
			items: [readIssue, pullItem()],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		});
		for (const one of [
			row("ci_failing", { card: PR_KEY, head: "abc1234" }),
			row("review_comments", PR_KEY),
			row("comment", ISSUE_KEY),
			row("mention", { card: ISSUE_KEY, at: "2026-12-01T00:00:00Z" }),
			row("conflict", PR_KEY),
			row("pr_closed", { card: PR_KEY, state: "closed" }),
			row("pr_under_closed_issue", { card: PR_KEY, issue: ISSUE_KEY }),
		])
			expect(unread(one), one.kind).toBe(false);
	});

	it("a card not read: every row about it stands, and which pull requests stand under a closed Issue", () => {
		const unread = unreadOf({
			...NOTHING,
			items: [readIssue],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		});
		expect(unread(row("ci_failing", { card: PR_KEY, head: "abc1234" }))).toBe(
			true,
		);
		expect(unread(row("conflict", PR_KEY))).toBe(true);
		expect(unread(row("pr_closed", { card: PR_KEY, state: "closed" }))).toBe(
			true,
		);
		expect(
			unread(row("pr_under_closed_issue", { card: PR_KEY, issue: ISSUE_KEY })),
		).toBe(true);
		// The Issue read: its rows are read.
		expect(unread(row("comment", ISSUE_KEY))).toBe(false);
	});

	it("an Issue whose state is ahead of the reading: which pull requests stand under it waits for theirs", () => {
		const unread = unreadOf({
			...NOTHING,
			items: [
				issue({
					state: "closed",
					stateAhead: true,
					comments: { count: 0 },
					asked: null,
				}),
				pullItem(),
			],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		});
		expect(
			unread(row("pr_under_closed_issue", { card: PR_KEY, issue: ISSUE_KEY })),
		).toBe(true);
		expect(unread(row("ci_failing", { card: PR_KEY, head: "abc1234" }))).toBe(
			false,
		);
	});

	it("a pull request's details not read: its checks and threads stand, not passing nor none", () => {
		const unread = unreadOf({
			...NOTHING,
			items: [readIssue, pullItem({ pull: undefined })],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		});
		expect(unread(row("ci_failing", { card: PR_KEY, head: "abc1234" }))).toBe(
			true,
		);
		expect(unread(row("review_comments", PR_KEY))).toBe(true);
		// What was read of it still is.
		expect(unread(row("conflict", PR_KEY))).toBe(false);
		expect(unread(row("pr_closed", { card: PR_KEY, state: "closed" }))).toBe(
			false,
		);
	});

	it("says once that every card of an open task is closed, as the fact; one still open or not read says nothing of it", () => {
		const closedIssue = issue({
			state: "closed",
			comments: { count: 0 },
			asked: null,
		});
		const merged = pullItem({ state: "merged" });
		const closedOf = (items: KnownItem[]) => {
			const reading = readInvariant({
				...NOTHING,
				items,
				agents: [],
				tasks: [task({ pulls: [itemAt(PR)] })],
			}).observations.get(aTaskId(7))!;
			return {
				seen: reading.seen.filter((one) => one.kind === "cards_closed"),
				notRead: reading.notRead,
			};
		};
		const all = closedOf([closedIssue, merged]);
		expect(all.seen).toHaveLength(1);
		expect(marksText(all.seen[0]!)).toBe(
			`${ISSUE_KEY} closed,${PR_KEY} merged`,
		);
		expect(all.seen[0]!.text).toBe(
			`タスクのカードがすべて閉じました (Issue ${URL} (クローズ済み)、PR ${PR} (マージ済み))。残作業は自分で判断して進め、なければ task done で完了を報告してください。`,
		);
		// The Issue open (the pull request's merge is `pr_closed`'s to say),
		// or the pull request open (`pr_under_closed_issue`'s): not this.
		expect(closedOf([readIssue, merged]).seen).toEqual([]);
		expect(closedOf([closedIssue, pullItem()]).seen).toEqual([]);
		// A card not read: not said, and a row of it stands (unread is not open).
		const partly = closedOf([closedIssue]);
		expect(partly.seen).toEqual([]);
		expect(partly.notRead(all.seen[0]!)).toBe(true);
		expect(all.notRead(all.seen[0]!)).toBe(false);
	});

	it("a merged or closed pull request: its checks, threads and conflict are read as none, so their rows go — never kept unread", () => {
		for (const state of ["merged", "closed"] as const) {
			const unread = unreadOf({
				...NOTHING,
				items: [
					readIssue,
					pullItem({
						state,
						pull: undefined,
						conflict: undefined,
					}),
				],
				agents: [],
				tasks: [task({ pulls: [itemAt(PR)] })],
			});
			expect(
				unread(row("ci_failing", { card: PR_KEY, head: "abc1234" })),
				state,
			).toBe(false);
			expect(unread(row("review_comments", PR_KEY)), state).toBe(false);
			expect(unread(row("conflict", PR_KEY)), state).toBe(false);
		}
	});

	it("a pull request the item says is merged, its details not read: its conflict is no gap", () => {
		const unread = unreadOf({
			...NOTHING,
			items: [
				readIssue,
				pullItem({ state: "merged", pull: undefined, conflict: undefined }),
			],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		});
		expect(unread(row("conflict", PR_KEY))).toBe(false);
	});

	it("REST's signals not read: a card's comments, mention and conflict stand", () => {
		const unread = unreadOf({
			...NOTHING,
			items: [
				issue(),
				pullItem({
					comments: undefined,
					asked: undefined,
					conflict: undefined,
				}),
			],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		});
		expect(unread(row("comment", ISSUE_KEY))).toBe(true);
		expect(
			unread(row("mention", { card: ISSUE_KEY, at: "2026-12-01T00:00:00Z" })),
		).toBe(true);
		expect(unread(row("conflict", PR_KEY))).toBe(true);
		expect(unread(row("comment", PR_KEY))).toBe(true);
		// Not another card's.
		expect(
			unread(
				row("ci_failing", {
					card: linkId("https://github.com/acme/app/pull/90"),
					head: "abc",
				}),
			),
		).toBe(false);
	});
});

describe("a task's observations: what its member must hear (its rows to the member)", () => {
	it("says a failing check per head, and nothing while checks run on it", () => {
		expect(
			observed(readInvariant(withPull({ checks: "failing", head: "abc1234" }))),
		).toEqual([
			[
				`task ${aTaskId(7)}: ci_failing https://github.com/acme/app/issues/9@abc1234`,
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
			[
				`task ${aTaskId(7)}: review_comments https://github.com/acme/app/issues/9`,
				2,
			],
		]);
		// Every thread answered by us: nothing waits on us.
		expect(
			observed(readInvariant(withPull({ unresolved: 3, awaiting: 0 }))),
		).toEqual([]);
	});

	it("says an open pull request under a closed Issue", () => {
		const reading = readInvariant({
			...NOTHING,
			items: [issue()],
			agents: [agent({ status: "idle" })],
			tasks: [task()],
			cardsOf: (one) =>
				cardsRead(one, {
					state: { kind: "closed" },
					orphans: [
						{
							card: linkId("https://github.com/acme/app/pull/5"),
							issue: linkId(URL),
						},
					],
				}),
		});
		expect(observed(reading)).toEqual([
			[
				`task ${aTaskId(7)}: pr_under_closed_issue https://github.com/acme/app/issues/5 ${URL}`,
				undefined,
			],
		]);
		expect(reading.observations.get(aTaskId(7))?.seen[0]?.text).toContain(
			"acme/app#5",
		);
	});

	it("says a card's comments by their count, quiet when DevHub's side or the person wrote the last", () => {
		const commented = (devhub: boolean, mine = false) =>
			readInvariant({
				...NOTHING,
				items: [
					issue({
						comments: {
							count: 4,
							last: { author: "carol", devhub, mine },
						},
					}),
				],
				agents: [],
				tasks: [task()],
			}).observations.get(aTaskId(7))!.seen;
		expect(commented(false)).toEqual([
			expect.objectContaining({
				subject: { kind: "task", id: aTaskId(7) },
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

describe("GitHub on a task's cards goes to its member, with what to do next", () => {
	const texts = (input: InvariantInput, kind: string) =>
		(readInvariant(input).observations.get(aTaskId(7))?.seen ?? [])
			.filter((one) => one.kind === kind)
			.map((one) => [marksText(one), one.text]);

	it("says a review's verdict on an open pull request, each its own event", () => {
		expect(texts(withPull({ review: "approved" }), "review_approved")).toEqual([
			[
				linkId(PR),
				`${PR} がレビューで承認されました。次の工程は自分で判断して進めてください。マージなどマスターの判断が要ることは、エスカレーションで頼んでください。`,
			],
		]);
		expect(
			texts(withPull({ review: "changes_requested" }), "changes_requested"),
		).toEqual([
			[
				linkId(PR),
				`${PR} にレビューで変更を求められました。各指摘が妥当かどうかを確認した上で対応し、各スレッドに返信してください。設計上いまのままのほうがよいときは、理由を説明してください。`,
			],
		]);
		for (const review of ["review_required", undefined] as const)
			expect(
				observed(
					readInvariant(withPull(review === undefined ? {} : { review })),
				).filter(
					([key]) =>
						String(key).includes("review_approved") ||
						String(key).includes("changes_requested"),
				),
			).toEqual([]);
	});

	it("says a pull request merged, whether or not its Issue is open, and one closed unmerged", () => {
		expect(
			texts(withPull({}, { pulls: [itemAt(PR)] }, "merged"), "pr_closed"),
		).toEqual([
			[
				`${linkId(PR)} merged`,
				`${PR} がマージされました。残作業は自分で判断して進め、なければ task done で完了を報告してください。`,
			],
		]);
		expect(texts(withPull({}, {}, "closed"), "pr_closed")).toEqual([
			[
				`${linkId(PR)} closed`,
				`${PR} がマージされずに閉じられました。理由を確かめ、続けるかをエスカレーションで質問してください。`,
			],
		]);
	});

	it("says each Issue of the task closed, by why it was closed", () => {
		const closed = (over: Partial<KnownItem>): InvariantInput => ({
			...NOTHING,
			items: [issue({ state: "closed", comments: { count: 0 }, ...over })],
			agents: [agent({ status: "idle" })],
			tasks: [task()],
		});
		expect(texts(closed({ stateReason: "completed" }), "issue_closed")).toEqual(
			[
				[
					URL,
					`${URL} が閉じられました。残作業は自分で判断して進め、なければ task done で完了を報告してください。`,
				],
			],
		);
		expect(
			texts(closed({ stateReason: "not_planned" }), "issue_closed"),
		).toEqual([
			[
				URL,
				`${URL} が閉じられました (理由: 対応しない)。理由を確かめ、続けるかをエスカレーションで質問してください。`,
			],
		]);
		expect(
			texts(closed({ stateReason: "duplicate" }), "issue_closed")[0]![1],
		).toContain("(理由: 重複)");
		// Open: nothing.
		expect(
			texts(
				{
					...NOTHING,
					items: [issue({ comments: { count: 0 } })],
					agents: [agent({ status: "idle" })],
					tasks: [task()],
				},
				"issue_closed",
			),
		).toEqual([]);
	});

	it("marks the viewer's own comment quiet, never as the master's words", () => {
		const seen = readInvariant({
			...NOTHING,
			items: [
				issue({
					comments: {
						count: 2,
						last: {
							url: `${URL}#issuecomment-2`,
							author: "me",
							devhub: false,
							mine: true,
						},
					},
				}),
			],
			agents: [agent({ status: "idle" })],
			tasks: [task()],
		}).observations.get(aTaskId(7))!.seen;
		expect(seen.filter((one) => one.kind === "comment")).toEqual([
			expect.objectContaining({
				quiet: true,
				text: `${URL}#issuecomment-2 に me のコメントがあります。読んで、妥当かどうかを確認した上で対応してください。設計上いまのままのほうがよいときは、理由を説明してください。`,
			}),
		]);
		expect(seen.find((one) => one.kind === "comment")).not.toHaveProperty(
			"fromMaster",
		);
	});

	it("keeps a review's verdict unread while the pull request's details are not read", () => {
		const notRead = readInvariant({
			...NOTHING,
			items: [
				issue({ comments: { count: 0 }, asked: null }),
				knownItem(PR, {
					title: "fix",
					assignedToMe: true,
					comments: { count: 0 },
					asked: null,
					conflict: false,
				}),
			],
			agents: [],
			tasks: [task({ pulls: [itemAt(PR)] })],
		}).observations.get(aTaskId(7))!.notRead;
		for (const kind of ["review_approved", "changes_requested"] as const)
			expect(
				notRead({ subject: taskSubject(aTaskId(7)), kind, marks: linkId(PR) }),
				kind,
			).toBe(true);
	});
});

describe("an item link's key", () => {
	it("is the item's URL without what follows its number; other links have none", () => {
		expect(linkedItem(`${PR}/files#diff`)).toBe(linkId(PR));
		expect(linkedItem("https://notion.so/page")).toBeUndefined();
		expect(linkedItem("devhub:agent/abcd")).toBeUndefined();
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
				"o/r#7 にはもうエージェント (Claude 7) がいます。何も始めていません。そのエージェントに続けさせるか、止めてからもう一度始めてください。",
			);
	});

	it("is silent for other items, agents with no link, and nobody", () => {
		expect(startRefusal([], item)).toBeUndefined();
		expect(
			startRefusal(
				[{ name: "a", meta: {} }, on("https://github.com/o/r/issues/8")],
				item,
			),
		).toBeUndefined();
		expect(
			startRefusal([on("https://github.com/o/other/issues/7")], item),
		).toBeUndefined();
	});
});
