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

	it("flags a 処理中 task nobody moves: stalled with its agents stopped, unowned with none open", () => {
		expect(
			clauses(
				readInvariant({
					items: [issue()],
					agents: [agent({ status: "idle" })],
					tasks: [task()],
				}),
			),
		).toEqual([["task 7", "stalled"]]);
		expect(
			clauses(readInvariant({ items: [issue()], agents: [], tasks: [task()] })),
		).toEqual([["task 7", "unowned"]]);
		// A stopping agent is not at work.
		expect(
			clauses(
				readInvariant({
					items: [],
					agents: [agent({ stopping: true })],
					tasks: [task({ links: [] })],
				}),
			),
		).toEqual([["task 7", "stalled"]]);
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
		expect(clauses(reading)).toEqual([["task 7", "stalled"]]);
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
			taskBreach: { clause: "stalled" },
		});
		expect(reading.agents.get("zz-9")).toMatchObject({
			settled: false,
			breach: { clause: "untasked" },
		});
		expect(reading.tasks.get(7)).toMatchObject({ clause: "stalled" });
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
			'[task.stalled] task=7「API整理」 ws=api — 担当 (agent=a1b2c3d4) が止まっていて、誰も進めていない。様子を読んで (agent read) 続きを指示する (agent send / agent resume task=7) か、付け替える (agent new --task 7)。終わっていれば task done 7 --note "<結果>"。解決: 担当のどれかが作業中になるか、タスクが完了する',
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
						key: "t3 maybe_done",
						node: "t3",
						title: "UI",
						breach: {
							clause: "maybe_done",
							detail: "リンクしたものがすべて閉じた",
							onset: "PR acme/app#1 がマージされた",
						},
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
			"[task.maybe_done] task=3「UI」 — PR acme/app#1 がマージされた。リンクしたものがすべて閉じた",
			"[gate.stalled] gate=2 — task=4 が待っている",
		]);
		expect(watch.needsAction().map((one) => [one.kind, one.subject])).toEqual([
			["plan", "plan t3 maybe_done"],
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
		expect(first).toBe("5 stalled");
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
		expect(watch.edge(line)).toBe("9 stalled");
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

		it("gets the hint on its task.stalled and task.unowned lines: gate it with lane-left", () => {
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
