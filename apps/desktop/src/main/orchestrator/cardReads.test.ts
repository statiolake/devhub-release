import { aNode } from "../../model/ids.testKit.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { escalationsShown, taskWireOf } from "./boardWire.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { itemAt, knownItem } from "../../model/github.testKit.js";
import { type KnownItem, gitHubItemUrl, linkId } from "../../model/github.js";
import { describe, expect, it } from "vitest";
import { CardGoneError } from "./cardGone.js";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";
import { taskRef } from "../../model/plan.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import {
	assignmentWorkflows,
	readBack,
	ISSUE_URL,
	causes,
	world,
	issue,
	issueAt,
	ISSUE_9_ELSEWHERE,
	H,
	issueTask,
} from "./orchestratorWorld.testKit.js";
import { limitReached } from "../shell/githubHttp.js";

describe("a migrated task's pull requests, once GitHub is read", () => {
	const I1 = "https://github.com/acme/app/issues/1";
	const I2 = "https://github.com/acme/app/issues/2";
	const P1 = "https://github.com/acme/app/pull/10";
	const P2 = "https://github.com/acme/app/pull/20";

	/** A store loaded from a file whose tasks kept `links` the old way. */
	function oldStore(links: readonly (readonly string[])[]): TaskStore {
		const dir = makeTempDir("links-");
		const first = TaskStore.load(dir).store;
		for (const [at] of links.entries())
			first.createTask({ title: `T${String(at + 1)}` }, 1);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			version: number;
			tasks: Record<string, unknown>[];
		};
		raw.version = 5;
		raw.tasks = raw.tasks.map((one, at) => {
			const { pulls: _pulls, ...old } = one;
			return { ...old, links: links[at] };
		});
		writeFileSync(path, JSON.stringify(raw));
		return TaskStore.load(dir).store;
	}
	const item = (
		url: string,
		related: readonly string[],
		extra: Partial<KnownItem> = {},
	): KnownItem =>
		knownItem(url, {
			assignedToMe: true,
			...(related.length === 0 ? {} : { related: related.map(itemAt) }),
			...extra,
		});

	it("starts a PR-only task with no pull request, and keeps a task's pull requests on its record whatever GitHub relates them to", () => {
		const store = oldStore([[P1], [I2, P1, P2]]);
		const run = world({ store });
		// Which Issue a PR-only task's pull request closes needs GitHub: the
		// load drops it, and the task starts with none.
		expect(store.task(taskId(1))).toMatchObject({ pulls: [] });
		expect(store.task(taskId(1))?.issue).toBeUndefined();
		// A task with an Issue keeps its pull requests meanwhile, read by URL.
		expect(store.task(taskId(2))).toMatchObject({
			issue: itemAt(I2),
			pulls: [P1, P2].map(itemAt),
		});
		expect(run.service.cardReads.taskItems().map(gitHubItemUrl)).toEqual(
			expect.arrayContaining([I2, P1, P2]),
		);
		// Not read in full yet (P1), or not read (P2): nothing is dropped.
		run.invariant.items = [
			item(P1, [I1], { relatedUnknown: "cut short" }),
			item(I2, []),
		];
		run.service.githubPolled();
		expect(store.task(taskId(2))).toMatchObject({
			pulls: [P1, P2].map(itemAt),
		});
		// Read in full, P1 related to the Issue on neither side: it stays —
		// the record is the fact.
		run.invariant.items = [item(P1, [I1]), item(I2, []), item(P2, [I2])];
		run.service.githubPolled();
		expect(store.task(taskId(2))).toMatchObject({
			issue: itemAt(I2),
			pulls: [P1, P2].map(itemAt),
		});
		expect(store.task(taskId(1))).toMatchObject({ pulls: [] });
		expect(store.task(taskId(1))?.issue).toBeUndefined();
		expect(run.logs.join("\n")).not.toContain("was detached");
		// The conversion's drop is said.
		const told = run.to
			.filter((one) => one.text.includes("タスクのリンクを直しました"))
			.map((one) => one.text)
			.join("\n");
		expect(told).not.toContain("関係がない");
		expect(told).toMatch(/%1「T1」.*acme\/app#10/u);
	});

	it("detaches a pull request GitHub answers is not there or not this token's, saying why", async () => {
		const store = oldStore([[I2, P1, P2]]);
		const run = world({
			store,
			readCard: (url) =>
				Promise.reject(
					url === P2
						? new CardGoneError(
								url,
								`Could not resolve to a PullRequest: ${url}`,
							)
						: new Error("timed out"),
				),
		});
		run.invariant.items = [item(I2, [], { relatedUnknown: "cut short" })];
		run.service.githubPolled();
		await nextMoment();
		await nextMoment();
		expect(store.task(taskId(1))).toMatchObject({
			issue: itemAt(I2),
			pulls: [itemAt(P1)],
		});
		expect(run.logs.join("\n")).toContain(
			`[devhub] orchestrator: %1's pull request ${P2} was detached: it is not on GitHub or not this token's to read (`,
		);
		expect(
			run.to
				.filter((one) => one.text.includes("タスクのリンクを直しました"))
				.at(-1)?.text,
		).toMatch(
			/- %1「T1」: PR acme\/app#20 を外した: GitHub で見つからないか、読めない \(.*Could not resolve to a PullRequest/u,
		);
		// One that may pass (P1: a timeout) stays, and is not asked again
		// this launch.
		run.service.githubPolled();
		await nextMoment();
		expect(store.task(taskId(1))).toMatchObject({ pulls: [itemAt(P1)] });
		expect(run.logs.join("\n")).not.toContain(
			`pull request ${P1} was detached`,
		);
		// What was read on demand is kept only while an open task holds it:
		// the detached one goes (`#release`).
		run.later(1_000);
		expect(run.service.retainedCounts()).toMatchObject({ pullsRead: 1 });
	});
});

describe("cards read again before a refusal by state (readCards fresh)", () => {
	it("reads every card of the task again, read or not", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = issueTask(run);
		run.later(1_000);
		// The pass's own re-read before telling aside.
		await loopTurn();
		const before = reads.length;
		await run.service.cardReads.readCards({
			operation: "task done",
			tasks: [task.id],
			fresh: true,
		});
		expect(reads.slice(before)).toEqual([ISSUE_URL]);
	});

	it("before telling anything, reads the task's cards again: the cache says the card is the person's, GitHub now says someone else's, which its workflow holds — nothing is told", async () => {
		const reads: string[] = [];
		let mine = true;
		const run = world({
			workflows: assignmentWorkflows,
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				run.invariant.items = [issue({ assignedToMe: mine })];
				return Promise.resolve();
			},
		});
		const task = issueTask(run);
		const notices = () =>
			run.sent.filter(
				(one) =>
					one.startsWith("[task.notice]") &&
					one.includes(`%${String(task.id)}`),
			);
		// Someone else took the card on GitHub; the cache does not know yet.
		mine = false;
		run.later(1_000);
		await loopTurn();
		run.later(1_000);
		await loopTurn();
		expect(reads).toContain(ISSUE_URL);
		// The move into the paused state is said, once, as a fact
		// (card_held); nothing asks the leader to drive the task.
		expect(notices()).toEqual([
			expect.stringContaining(
				"[card_held] カードが保留の工程「担当が他の人」に移りました",
			),
		]);
		// No exit_approval on that state: the leader may move it back, and no
		// gate is spoken of.
		expect(notices()[0]).toContain(
			"ワークフローの規則に沿わない移動なら戻してください",
		);
		expect(notices()[0]).not.toContain("ゲート");
		expect(run.service.states.all().get(task.id)?.kind).not.toBe("answer");
	});

	it("before telling anything, reads the task's cards again: still holding, it is told, once read", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = issueTask(run);
		const notices = () =>
			run.sent.filter(
				(one) =>
					one.startsWith("[task.notice]") &&
					one.includes(`%${String(task.id)}`),
			);
		run.later(1_000);
		expect(notices()).toEqual([]);
		await loopTurn();
		run.later(1_000);
		await loopTurn();
		expect(reads).toEqual([ISSUE_URL]);
		expect(notices()).toHaveLength(1);
		expect(notices()[0]).toContain("start_member");
	});

	it("does not read a card that is already read when not fresh", async () => {
		const reads: string[] = [];
		const run = world({
			items: [issue()],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = issueTask(run);
		run.later(1_000);
		// The pass's own re-read before telling aside.
		await loopTurn();
		const before = reads.length;
		await run.service.cardReads.readCards({
			operation: "task done",
			tasks: [task.id],
		});
		expect(reads.slice(before)).toEqual([]);
	});

	it("fails with GitHub's reason when a card cannot be read again, instead of judging on the old reading", async () => {
		const run = world({
			items: [issue()],
			readCard: () =>
				Promise.reject(limitReached("GitHub rate limit: 0/5000", undefined)),
		});
		const task = issueTask(run);
		run.later(1_000);
		await expect(
			run.service.cardReads.readCards({
				operation: "task done",
				tasks: [task.id],
				fresh: true,
			}),
		).rejects.toThrow(
			/task done: DevHub は GitHub から .*を読めませんでした: .*rate limit/u,
		);
	});
});

describe("linked cards the passes have not read: read on demand as the loop sweeps", () => {
	const OTHER = "https://github.com/acme/app/issues/777";
	/** The source's word: OTHER unread, due a read now (none while `held`). */
	const due = (held?: string) => ({
		read: held === undefined ? [itemAt(OTHER)] : [],
		unread: [itemAt(OTHER)],
		...(held === undefined ? {} : { held }),
	});
	const failing =
		(words = "GitHub answered 502.") =>
		(): Promise<unknown> =>
			Promise.reject(new Error(words));
	/** DevHub's own failures `github_unread` on the アプリ内通知, by key: a gate's cards alone. */
	const notices = (run: ReturnType<typeof world>) =>
		[...run.notices.keys()].filter((key) =>
			key.startsWith("orchestrator:github_unread:"),
		);
	/** A pass, and the reads on demand it started settled. */
	const sweep = async (run: ReturnType<typeof world>, ms = 61_000) => {
		run.later(ms);
		await nextMoment();
		await nextMoment();
	};

	it("reads an unread card on demand within the pass, once while in flight, and raises nothing", async () => {
		const reads: string[] = [];
		let answer: (() => void) | undefined;
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return new Promise<void>((done) => {
					answer = done;
				});
			},
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		run.invariant.due = due();
		run.later(61_000);
		expect(reads).toEqual([OTHER]);
		// In flight: the next sweeps do not ask it again.
		run.service.observe();
		run.later(61_000);
		expect(reads).toEqual([OTHER]);
		// Read: the source no longer has it due, its facts are in.
		run.invariant.items = [issueAt(OTHER)];
		run.invariant.due = { read: [], unread: [] };
		answer?.();
		await sweep(run);
		// Read, the task is quiescent with its member to ask for: the cards
		// are read again before telling (fresh), once.
		await sweep(run);
		expect(reads).toEqual([OTHER, OTHER]);
		expect(causes(run)).toEqual([]);
		expect(notices(run)).toEqual([]);
		expect(taskWireOf(run, task.id).cardsHold).not.toBe("カード未読");
	});

	it("says a card unread while the rate limit holds the reads, with its words, and one on its way as reading", async () => {
		const run = world({ items: [], readCard: () => Promise.resolve() });
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		run.invariant.due = { read: [], unread: [itemAt(OTHER)] };
		await sweep(run);
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "unread",
			on: { kind: "github" },
		});
		run.invariant.due = {
			read: [],
			unread: [itemAt(OTHER)],
			held: "GitHub の rate limit: 残り 3/5000 points",
		};
		await sweep(run);
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "unread",
			on: {
				kind: "rate_limit",
				words: "GitHub の rate limit: 残り 3/5000 points",
			},
		});
	});

	it("never raises a card for being unread alone: nothing due, nothing read, nothing raised", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		run.invariant.due = { read: [], unread: [itemAt(OTHER)] };
		for (let pass = 0; pass < 5; pass += 1) await sweep(run);
		expect(reads).toEqual([]);
		expect(causes(run)).toEqual([]);
		expect(notices(run)).toEqual([]);
		expect(taskWireOf(run, task.id).cardsHold).toBe("カード未読");
	});

	it("says a read that failed on the task, with GitHub's words; failing on, it is the report of that cause on the task, tried on under it, and over once the card is read", async () => {
		let reads = 0;
		const run = world({
			items: [],
			readCard: () => {
				reads += 1;
				return failing()();
			},
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		run.invariant.due = due();
		await sweep(run);
		const wire = taskWireOf(run, task.id);
		expect(wire.cardsHold).toBe("カード未読");
		expect(wire.state.kind).toBe("unread");
		// On the task itself: the read failed, and why — never a bare 未読込.
		expect(run.service.states.all().get(task.id)).toMatchObject({
			kind: "unread",
			on: {
				kind: "retry",
				failed: { reason: { message: "GitHub answered 502." } },
			},
		});
		expect(causes(run)).toEqual([]);
		await sweep(run);
		await sweep(run);
		await sweep(run);
		expect(causes(run)).toEqual([["github", [task.id]]]);
		expect(run.service.states.all().get(task.id)?.kind).toBe("answer");
		const [raised] = run.service.troubles.all();
		// The report quotes the person's words, and keeps an Agent's.
		expect(raised!.reason?.message).toContain("GitHub answered 502.");
		expect(raised!.markdown).toContain(raised!.reason!.shown);
		expect(raised!.markdown).not.toContain("GitHub answered 502.");
		// Nowhere else: no notice, no escalation.
		expect(run.notices.size).toBe(0);
		expect(escalationsShown(run.service)).toEqual([]);
		// Failing again: the same one, however long.
		await sweep(run, 3 * 60 * 60_000);
		await sweep(run);
		expect(run.service.troubles.all().map((one) => one.id)).toEqual([
			raised!.id,
		]);
		// 「再試行」 reads it again now, not at the next sweep; failing once
		// more, the same report stands.
		const before = reads;
		run.service.troubles.handleTrouble(raised!.id, "retry");
		await nextMoment();
		await nextMoment();
		expect(reads).toBeGreaterThan(before);
		await sweep(run);
		expect(causes(run)).toEqual([["github", [task.id]]]);
		expect(run.service.troubles.all().map((one) => one.id)).toEqual([
			raised!.id,
		]);
		// Read at last: over at once.
		run.invariant.items = [issueAt(OTHER)];
		run.invariant.due = { read: [], unread: [] };
		run.invariant.readAt.set(linkId(OTHER), run.clock.now());
		await sweep(run);
		expect(causes(run)).toEqual([]);
	});

	it("says a card that only a gate waits on, no task's, in a notice of its own: 「再試行」 reads it again now, and read, it is over", async () => {
		let reads = 0;
		let answers = false;
		const run = world({
			items: [issue({ assignedToMe: false, assignees: ["carol"] })],
			readCard: (url) => {
				if (url !== OTHER) return Promise.resolve();
				reads += 1;
				return answers ? Promise.resolve() : failing()();
			},
		});
		const task = run.service.tasks.newTask({ title: "後続" });
		run.service.gates.newGate({
			conditions: [{ kind: "changed", item: itemAt(OTHER) }],
			by: { kind: "party", name: "upstream maintainer" },
			before: [taskRef(task.id)],
		});
		run.invariant.due = due();
		await sweep(run);
		await sweep(run);
		const key = `orchestrator:github_unread:${linkId(OTHER)}`;
		expect(notices(run)).toEqual([key]);
		const notice = run.notices.get(key)!;
		expect(notice.summary).toContain(OTHER);
		expect(notice.detail).toContain("ゲートがこのカードを待っています。");
		expect(notice.detail).toContain("トークンのスコープ（repo, read:project）");
		// It stops no task's own work: nothing is reported on one.
		expect(causes(run)).toEqual([]);
		// Pressed while GitHub still fails: read now, and the notice stands.
		const before = reads;
		run.invariant.due = { read: [], unread: [itemAt(OTHER)] };
		notice.retry!();
		await nextMoment();
		await nextMoment();
		expect(reads).toBe(before + 1);
		expect(notices(run)).toEqual([key]);
		answers = true;
		run.invariant.due = { read: [], unread: [] };
		notice.retry!();
		await nextMoment();
		await nextMoment();
		expect(reads).toBe(before + 2);
		expect(notices(run)).toEqual([]);
	});

	it("says the card itself where GitHub answers that it is not there, one report for its tasks", async () => {
		const run = world({
			items: [],
			readCard: (url) =>
				Promise.reject(new CardGoneError(url, "Could not resolve to an Issue")),
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		run.invariant.due = due();
		for (let pass = 0; pass < 4; pass += 1) await sweep(run);
		expect(causes(run)).toEqual([
			[expect.stringMatching(/^card /u), [task.id]],
		]);
		const [raised] = run.service.troubles.all();
		expect(raised!.title).toContain(OTHER);
		expect(raised!.markdown).toContain(
			"トークンのスコープ（repo, read:project）",
		);
	});

	it("a restart does not close the report nor ring again while the card is still not read", async () => {
		const first = world({ items: [], readCard: failing() });
		const task = first.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		first.invariant.due = due();
		for (let pass = 0; pass < 4; pass += 1) await sweep(first);
		const [raised] = first.service.troubles.all();
		const alerts: number[] = [];
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now(),
			readCard: failing(),
			ports: { troubleRaised: (report) => alerts.push(report.id) },
		});
		run.invariant.due = due();
		for (let pass = 0; pass < 6; pass += 1) await sweep(run);
		expect(causes(run)).toEqual([["github", [task.id]]]);
		expect(run.service.troubles.trouble(raised!.id)?.handled).toBeUndefined();
		expect(alerts).toEqual([]);
	});

	it("is over once GitHub gave the card, by whatever read, and not for a failure let go: off as at every launch, nothing is tried, but a pass reads", async () => {
		const first = world({ items: [], readCard: failing() });
		const task = first.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		first.invariant.due = due();
		for (let pass = 0; pass < 4; pass += 1) await sweep(first);
		const [raised] = first.service.troubles.all();
		const run = world({
			items: [issueAt(OTHER)],
			store: readBack(first),
			start: first.clock.now(),
			mode: "off",
			readCard: failing(),
		});
		run.invariant.due = { read: [], unread: [] };
		for (let pass = 0; pass < 6; pass += 1) await sweep(run);
		expect(causes(run)).toEqual([["github", [task.id]]]);
		// Read before it was reported: no evidence either.
		run.invariant.readAt.set(linkId(OTHER), raised!.at - 1);
		await sweep(run);
		expect(causes(run)).toEqual([["github", [task.id]]]);
		run.invariant.readAt.set(linkId(OTHER), run.clock.now());
		await sweep(run);
		expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe("over");
	});

	it("raises nothing for the rate limit: held, it is said in the log and read after the reset", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.reject(
					limitReached(
						"GitHub rate limit: 12/5000 points left, resets at 2026-11-05T01:00:00.000Z",
						undefined,
					),
				);
			},
		});
		run.service.tasks.newTask({ title: "API整理", issue: itemAt(OTHER) });
		const held =
			"GitHub の rate limit: 残り 12/5000 points、2026-11-05T01:00:00.000Z にリセット (その後に読む)";
		run.invariant.due = due(held);
		await sweep(run);
		await sweep(run);
		expect(reads).toEqual([]);
		expect(causes(run)).toEqual([]);
		expect(notices(run)).toEqual([]);
		expect(
			run.logs.filter((one) => one.includes("wait for the rate limit")),
		).toEqual([
			`[devhub] github-unread: 1 linked card(s) wait for the rate limit: ${held}`,
		]);
		// The reset: due again. A read refused for the rate limit still is no failure.
		run.invariant.due = due();
		await sweep(run);
		expect(reads).toEqual([OTHER]);
		expect(causes(run)).toEqual([]);
		expect(notices(run)).toEqual([]);
	});

	it("before GitHub's first complete pass, says a card whose read on demand failed: a task 未読 for good is never silent", async () => {
		const run = world({ readCard: failing() });
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		run.later(61_000);
		expect(taskWireOf(run, task.id).state.kind).toBe("unread");
		expect(causes(run)).toEqual([]);
		run.invariant.due = due();
		for (let pass = 0; pass < 4; pass += 1) await sweep(run);
		expect(causes(run)).toEqual([["github", [task.id]]]);
	});

	it("still nudges a task that has another, workable card", async () => {
		const run = world({
			items: [],
			readCard: (url) =>
				url === OTHER ? failing()() : Promise.resolve(undefined),
		});
		run.service.tasks.newTask({ title: "未読だけ", issue: itemAt(OTHER) });
		const task = issueTask(run);
		run.invariant.items = [issue()];
		run.invariant.due = due();
		await sweep(run);
		expect(run.sent.join("\n")).toContain(`[task.notice] %${String(task.id)}`);
	});
});

describe("cards read on demand (readCards)", () => {
	const OTHER = "https://github.com/acme/app/issues/777";

	it("reads each unread root card of the tasks once, and the links about to be linked", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				return Promise.resolve();
			},
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: itemAt(OTHER),
		});
		await run.service.cardReads.readCards({
			operation: "task link",
			tasks: [task.id],
			links: [itemAt(OTHER), itemAt(`${ISSUE_URL}#issuecomment-1`)],
		});
		expect(reads.sort()).toEqual([ISSUE_URL, OTHER].sort());
		// Read cards are not read again.
		reads.length = 0;
		run.invariant.items = [issue()];
		await run.service.cardReads.readCards({
			operation: "task link",
			links: [itemAt(ISSUE_URL)],
		});
		expect(reads).toEqual([]);
	});
});

describe("a line about no task, its cards read again before it goes", () => {
	const OTHER = "https://github.com/acme/app/issues/777";
	const other = () => issueAt(OTHER, { title: "別の件" });
	const untracked = (run: ReturnType<typeof world>) =>
		run.service.events
			.recent(100)
			.flatMap(({ event }) =>
				event.type === "devhub.untracked_issues" ? [event.text] : [],
			);

	it("an untracked Issue: mine no more on GitHub, nothing is said; still mine, it is said once, after the read", async () => {
		const reads: string[] = [];
		let mine = false;
		const run = world({
			items: [],
			readCard: (url) => {
				reads.push(url);
				run.invariant.items = mine ? [issue()] : [];
				return Promise.resolve();
			},
		});
		run.invariant.items = [issue()];
		run.later(61_000);
		expect(reads).toEqual([ISSUE_URL]);
		expect(untracked(run)).toEqual([]);
		await nextMoment();
		expect(untracked(run)).toEqual([]);
		expect(
			run.store.rows().filter((one) => one.kind === "untracked_issue"),
		).toEqual([]);
		// Assigned again: another telling, read for anew.
		mine = true;
		run.invariant.items = [issue()];
		run.later(61_000);
		expect(untracked(run)).toEqual([]);
		await nextMoment();
		expect(reads).toEqual([ISSUE_URL, ISSUE_URL]);
		expect(untracked(run)).toEqual([expect.stringContaining(ISSUE_URL)]);
		run.routerDone();
		run.later(61_000);
		await nextMoment();
		expect(reads).toHaveLength(2);
		expect(untracked(run)).toHaveLength(1);
	});

	it("an Issue whose task was closed is said with that task: work taken as done is not begun again for its Issue being open", async () => {
		const run = world({ items: [], readCard: () => Promise.resolve() });
		const first = run.store.createTask(
			{ title: "一度目", issue: itemAt(ISSUE_URL) },
			Date.now(),
		);
		run.store.close(
			first.id,
			{ what: "完了", note: "マスターの「完了」" },
			Date.now(),
		);
		const task = run.store.createTask(
			{ title: "二度目", issue: itemAt(ISSUE_URL) },
			Date.now(),
		);
		run.store.close(task.id, { what: "外す" }, Date.now());
		run.invariant.items = [issue(), other()];
		run.later(61_000);
		await nextMoment();
		const [text] = untracked(run);
		const lines = text!.split("\n");
		const at = lines.findIndex((line) => line.startsWith(ISSUE_URL));
		// The task closed last, once; the Issue never tracked has none.
		expect(lines[at + 1]).toContain(`%${String(task.id)} 「二度目」`);
		expect(lines[at + 1]).toContain("外す で閉じました");
		expect(text).not.toContain("一度目");
		expect(text!.match(/前に追跡していたタスク/gu)).toHaveLength(1);
	});

	it("one GitHub does not give is not said on the old reading: the アプリ内通知 says why, the others are told, and it is told once it is read", async () => {
		let answers = false;
		const run = world({
			items: [],
			readCard: (url) =>
				url === OTHER && !answers
					? Promise.reject(new Error("GitHub answered 502."))
					: Promise.resolve(),
		});
		// Read by the search: nothing is due a read of its own.
		run.invariant.due = { read: [], unread: [] };
		run.invariant.items = [issue(), other()];
		run.later(61_000);
		await nextMoment();
		expect(untracked(run)).toEqual([expect.stringContaining(ISSUE_URL)]);
		expect(untracked(run)[0]).not.toContain(OTHER);
		const key = `orchestrator:github_unread:${linkId(OTHER)}`;
		expect([...run.notices.keys()]).toEqual([key]);
		expect(run.notices.get(key)!.detail).toContain(
			"リーダーへの通知を止めています",
		);
		run.routerDone();
		answers = true;
		run.later(SWEEP_INTERVAL_MS);
		await nextMoment();
		expect(untracked(run)).toHaveLength(2);
		expect(untracked(run)[1]).toContain(OTHER);
		expect(untracked(run)[1]).not.toContain(ISSUE_URL);
		expect(run.notices.size).toBe(0);
	});

	it("GitHub's rate limit is a wait: nothing is said and no notice raised, and it is read again the next sweep", async () => {
		let limited = true;
		const run = world({
			items: [],
			readCard: () =>
				limited
					? Promise.reject(
							limitReached(
								"GitHub said to retry after 30 s: not asking again yet.",
								undefined,
							),
						)
					: Promise.resolve(),
		});
		run.invariant.items = [issue()];
		run.later(61_000);
		await nextMoment();
		expect(untracked(run)).toEqual([]);
		expect(run.notices.size).toBe(0);
		limited = false;
		run.later(SWEEP_INTERVAL_MS);
		await nextMoment();
		expect(untracked(run)).toHaveLength(1);
	});

	it("reads at most ten at once, however many a line is about, and says them all in one", async () => {
		const answer: (() => void)[] = [];
		let reads = 0;
		const run = world({
			items: [],
			readCard: () => {
				reads += 1;
				return new Promise<void>((done) => {
					answer.push(done);
				});
			},
		});
		const urls = Array.from(
			{ length: 12 },
			(_, at) => `https://github.com/acme/app/issues/${String(200 + at)}`,
		);
		run.invariant.items = urls.map((url) => issueAt(url));
		run.later(61_000);
		await nextMoment();
		expect(reads).toBe(10);
		for (const done of answer.splice(0)) done();
		await nextMoment();
		expect(reads).toBe(12);
		expect(untracked(run)).toEqual([]);
		for (const done of answer.splice(0)) done();
		await nextMoment();
		expect(untracked(run)).toHaveLength(1);
		for (const url of urls) expect(untracked(run)[0]).toContain(url);
	});

	it("a gate past its time: its item closed on GitHub by now, the gate is met and nothing is said; off, nothing is read for it", async () => {
		const reads: string[] = [];
		const run = world({
			items: [ISSUE_9_ELSEWHERE],
			readCard: (url) => {
				reads.push(url);
				run.invariant.items = [{ ...ISSUE_9_ELSEWHERE, state: "closed" }];
				return Promise.resolve();
			},
		});
		run.service.tasks.newTask({ title: "top" });
		run.service.gates.newGate({
			conditions: [
				{
					kind: "changed",
					item: itemAt("https://github.com/acme/app/issues/9"),
				},
			],
			by: { kind: "party", name: "upstream maintainer" },
			before: [aNode("t1")],
			expect: { kind: "within", ms: H },
		});
		const rows = () =>
			run.store.rows().filter((one) => one.kind === "gate_overdue");
		run.service.modes.setMode("off");
		run.later(2 * H);
		await nextMoment();
		expect(rows()).toHaveLength(1);
		expect(reads).toEqual([]);
		run.service.modes.setMode("full");
		run.later(1_000);
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		expect(reads).toEqual(["https://github.com/acme/app/issues/9"]);
		expect(rows()).toEqual([]);
		expect(run.sent.join("\n")).not.toContain("[devhub.gate_overdue]");
	});

	it.each([
		{ said: "devhub.gate_overdue", row: "gate_overdue", asked: [] },
		{
			said: "gate.check",
			row: "gate_check",
			asked: [{ kind: "external" as const, what: "upstream の返事" }],
		},
	])(
		"a gate met by the very reading it comes due in is not said ($said)",
		({ said, row, asked }) => {
			const run = world({ items: [ISSUE_9_ELSEWHERE] });
			run.service.tasks.newTask({ title: "top" });
			run.service.gates.newGate({
				conditions: [
					...asked,
					{
						kind: "changed",
						item: itemAt("https://github.com/acme/app/issues/9"),
					},
				],
				by: { kind: "party", name: "upstream maintainer" },
				before: [aNode("t1")],
				expect: { kind: "within", ms: H },
			});
			run.later(1_000);
			run.invariant.items = [{ ...ISSUE_9_ELSEWHERE, state: "closed" }];
			run.later(2 * H);
			run.later(61_000);
			expect(run.service.gates.all()).toEqual([]);
			expect(run.store.rows().filter((one) => one.kind === row)).toEqual([]);
			expect(run.sent.join("\n")).not.toContain(`[${said}]`);
		},
	);
});
