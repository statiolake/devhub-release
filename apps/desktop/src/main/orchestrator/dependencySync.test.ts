import type { TaskId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import { marksText } from "../../model/condition.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { itemAt, knownItem } from "../../model/github.testKit.js";
import { type KnownItem, itemId, linkId } from "../../model/github.js";
import type { BlockedByWrite } from "./githubWrites.js";
import { describe, expect, it } from "vitest";
import { bothRead } from "../../model/refusal.js";
import { taskRef } from "../../model/plan.js";
import {
	readBack,
	ORCH,
	world,
	issueAt,
	toldTo,
} from "./orchestratorWorld.testKit.js";

describe("the plan's dependencies and GitHub's blocked-by, one graph", () => {
	const A = "https://github.com/acme/app/issues/1";
	const B = "https://github.com/acme/app/issues/2";
	const C = "https://github.com/acme/lib/issues/3";
	const read = (
		url: string,
		number: number,
		blockedBy: KnownItem["blockedBy"],
	): KnownItem =>
		issueAt(url, {
			title: `#${String(number)}`,
			nodeId: `N${String(number)}`,
			...(blockedBy === undefined ? {} : { blockedBy }),
		});

	function fakeGitHub() {
		const writes: BlockedByWrite[][] = [];
		const refuse = new Set<string>();
		return {
			writes,
			refuse,
			writeBlockedBy: (changes: readonly BlockedByWrite[]) => {
				writes.push([...changes]);
				return Promise.resolve(
					changes.flatMap((one, at) =>
						refuse.has(itemId(one.blocker))
							? [{ at, reason: bothRead("no permission") }]
							: [],
					),
				);
			},
		};
	}

	it("imports GitHub dependencies after the blocker is explicitly linked", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = run.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		run.invariant.items = [
			read(A, 1, [knownItem(B), knownItem(C, { title: "lib を直す" })]),
			read(B, 2, []),
		];
		run.later(1_000);
		await nextMoment();
		run.service.githubPolled();
		await nextMoment();
		expect(run.store.tasks().map((one) => one.id)).toEqual([a.id, b.id]);
		expect(
			run.to.some((one) => one.agent === ORCH && one.text.includes(C)),
		).toBe(true);
		const made = run.service.tasks.newTask({
			title: "lib を直す",
			issue: itemAt(C),
		});
		run.service.githubPolled();
		await nextMoment();
		const tasks = run.service.board.taskWires();
		const after = tasks
			.find((one) => one.id === a.id)!
			.plan.after.map((one) => one.mark)
			.sort();
		expect(after).toEqual([taskMark(b.number), taskMark(made.number)].sort());
		expect(gh.writes).toEqual([]);
		expect(
			run.to.some(
				(one) =>
					one.agent === ORCH && one.text.includes("[devhub.dependency_sync]"),
			),
		).toBe(true);
		run.service.githubPolled();
		await loopTurn();
		expect(run.service.board.taskWires()).toHaveLength(tasks.length);
		expect(gh.writes).toEqual([]);
	});

	it("writes DevHub's edge to GitHub; a removal crosses only once both had it; no ping-pong", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = run.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		run.store.addEdges(
			[{ from: taskRef(b.id), to: taskRef(a.id) }],
			run.clock.now(),
		);
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.later(1_000);
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toEqual([
			[{ kind: "add", blocked: itemAt(A), blocker: itemAt(B) }],
		]);
		// GitHub not read back yet: its old answer changes nothing, however
		// many readings give it (settling until the write shows).
		for (let poll = 0; poll < 6; poll++) run.service.githubPolled();
		await loopTurn();
		const after = () =>
			run.service.board
				.taskWires()
				.find((one) => one.id === a.id)!
				.plan.after.map((one) => one.ref);
		expect(after()).toEqual([taskRef(b.id)]);
		expect(gh.writes).toHaveLength(1);
		// GitHub has it now: agreed.
		run.invariant.items = [read(A, 1, [knownItem(B)]), read(B, 2, [])];
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toHaveLength(1);
		// Taken off on GitHub: the edge goes, and nothing is written.
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.service.githubPolled();
		await loopTurn();
		expect(after()).toEqual([]);
		expect(gh.writes).toHaveLength(1);
	});

	// Off pauses what DevHub does: a write to GitHub waits for the turn-on,
	// level (the pair still to write is written by the first sync then).
	// What GitHub says is taken in as ever: reading goes on while off.
	it("holds its writes to GitHub while off, and writes on the turn-on; GitHub's side is taken in while off", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = run.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		const c = run.service.tasks.newTask({ title: "C", issue: itemAt(C) });
		run.service.modes.setMode("off");
		run.store.addEdges(
			[{ from: taskRef(b.id), to: taskRef(a.id) }],
			run.clock.now(),
		);
		run.invariant.items = [
			read(A, 1, []),
			read(B, 2, []),
			read(C, 3, [knownItem(B)]),
		];
		run.later(1_000);
		for (let poll = 0; poll < 3; poll++) run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toEqual([]);
		const after = (id: TaskId) =>
			run.service.board
				.taskWires()
				.find((one) => one.id === id)!
				.plan.after.map((one) => one.ref);
		expect(after(c.id)).toEqual([taskRef(b.id)]);
		// A pinned task goes as in full: its pair is written while off.
		run.service.tasks.setPinned(a.id, true);
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toEqual([
			[{ kind: "add", blocked: itemAt(A), blocker: itemAt(B) }],
		]);
		// Unpinned, another pair waits for the turn-on.
		run.service.tasks.setPinned(a.id, false);
		run.store.addEdges(
			[{ from: taskRef(a.id), to: taskRef(c.id) }],
			run.clock.now(),
		);
		run.invariant.items = [
			read(A, 1, [knownItem(B)]),
			read(B, 2, []),
			read(C, 3, [knownItem(B)]),
		];
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toHaveLength(1);
		run.service.modes.setMode("full");
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toEqual([
			[{ kind: "add", blocked: itemAt(A), blocker: itemAt(B) }],
			[{ kind: "add", blocked: itemAt(C), blocker: itemAt(A) }],
		]);
	});

	it("takes a pair off GitHub when DevHub takes the edge off; a refused write is DevHub's own failure on the アプリ内通知, never told to an agent nor an escalation; 「再試行」 tries it again", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = run.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		run.invariant.items = [read(A, 1, [knownItem(B)]), read(B, 2, [])];
		run.later(1_000);
		run.service.githubPolled();
		await loopTurn();
		run.store.editEdges(
			{
				add: [],
				remove: [{ from: taskRef(b.id), to: taskRef(a.id) }],
			},
			run.clock.now(),
		);
		gh.refuse.add(B.toLowerCase());
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toEqual([
			[{ kind: "remove", blocked: itemAt(A), blocker: itemAt(B) }],
		]);
		const told = () =>
			run.to.filter((one) => one.text.includes("消せませんでした")).length;
		const failures = () =>
			[...run.notices.entries()].filter(([key]) =>
				key.startsWith("orchestrator:sync_refused:"),
			);
		expect(told()).toBe(0);
		expect(failures()).toHaveLength(1);
		expect(failures()[0]![1].summary).toContain("消せませんでした");
		// Not tried again within the hour, not imported back.
		run.service.githubPolled();
		run.service.githubPolled();
		await loopTurn();
		expect(gh.writes).toHaveLength(1);
		expect(failures()).toHaveLength(1);
		expect(
			run.service.board.taskWires().find((one) => one.id === a.id)!.plan.after,
		).toEqual([]);
		expect(run.service.escalations.all()).toEqual([]);
		// 「再試行」: written again now; GitHub takes it, the notice goes.
		gh.refuse.delete(B.toLowerCase());
		failures()[0]![1].retry!();
		await loopTurn();
		expect(gh.writes).toHaveLength(2);
		// GitHub read back without the pair: the failure no longer holds.
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		run.service.githubPolled();
		await loopTurn();
		expect(failures()).toEqual([]);
	});

	it("says an untracked blocker once, though DevHub's own write to its Issue is read back in between, or GitHub gives its blockers short once", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = run.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		const outside = knownItem(C, { title: "lib" });
		const inside = knownItem(B, { title: "B" });
		const poll = async () => {
			run.service.githubPolled();
			await loopTurn();
			run.routerDone();
			await loopTurn();
		};
		const said = () =>
			run.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text.includes("[devhub.dependency_sync]") &&
					one.text.includes(C.toLowerCase()),
			).length;
		run.invariant.items = [read(A, 1, [outside]), read(B, 2, [])];
		run.later(1_000);
		await poll();
		expect(said()).toBe(1);
		// The plan's new edge is written to the same Issue: not judged until
		// GitHub's answer shows it.
		run.store.addEdges(
			[{ from: taskRef(b.id), to: taskRef(a.id) }],
			run.clock.now(),
		);
		await poll();
		expect(gh.writes).toHaveLength(1);
		await poll();
		run.invariant.items = [read(A, 1, [outside, inside]), read(B, 2, [])];
		await poll();
		// Its blockers not given in full: not read, not gone.
		run.invariant.items = [read(A, 1, undefined), read(B, 2, [])];
		await poll();
		run.invariant.items = [read(A, 1, [outside, inside]), read(B, 2, [])];
		await poll();
		expect(said()).toBe(1);
		// Read without it, then with it again: a new one.
		run.invariant.items = [read(A, 1, [inside]), read(B, 2, [])];
		await poll();
		run.invariant.items = [read(A, 1, [outside, inside]), read(B, 2, [])];
		await poll();
		expect(said()).toBe(2);
	});

	it("keeps what GitHub refused said while its Issue's blockers are not read", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		const a = run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = run.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		run.store.addEdges(
			[{ from: taskRef(b.id), to: taskRef(a.id) }],
			run.clock.now(),
		);
		run.invariant.items = [read(A, 1, []), read(B, 2, [])];
		gh.refuse.add(B.toLowerCase());
		run.later(1_000);
		run.service.githubPolled();
		await loopTurn();
		const failures = () =>
			[...run.notices.keys()].filter((key) =>
				key.startsWith("orchestrator:sync_refused:"),
			);
		expect(failures()).toHaveLength(1);
		run.invariant.items = [read(A, 1, undefined), read(B, 2, [])];
		run.service.githubPolled();
		await loopTurn();
		expect(failures()).toHaveLength(1);
		// Its task closed: nothing waits to be written, says the next reading.
		await run.service.endings.dropTask(a.id);
		run.service.githubPolled();
		await loopTurn();
		expect(failures()).toEqual([]);
	});

	it("does not make a blocker's task again once it was dropped, while GitHub keeps the pair", async () => {
		const gh = fakeGitHub();
		const run = world({ items: [], writeBlockedBy: gh.writeBlockedBy });
		run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		run.invariant.items = [read(A, 1, [knownItem(C, { title: "lib" })])];
		run.later(1_000);
		run.service.githubPolled();
		const made = run.service.tasks.newTask({ title: "C", issue: itemAt(C) });
		run.service.githubPolled();
		run.service.endings.dropTask(made.id);
		run.service.githubPolled();
		run.service.githubPolled();
		await loopTurn();
		expect(
			run.service.board.taskWires().some((one) => one.issue?.title === "lib"),
		).toBe(false);
		expect(gh.writes).toEqual([]);
	});

	it("reads the blocked Issue again before it says an untracked blocker: blocked by it no more on GitHub, nothing is said", async () => {
		const reads: string[] = [];
		const run = world({
			items: [],
			readCard: async (url) => {
				reads.push(url);
				await Promise.resolve();
				run.invariant.items = [read(A, 1, [])];
			},
		});
		run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		run.invariant.items = [read(A, 1, [knownItem(C, { title: "lib" })])];
		run.service.githubPolled();
		const rows = () =>
			run.store.rows().filter((one) => one.kind === "dependency_sync");
		expect(rows()).toMatchObject([
			{ subject: { kind: "item", key: linkId(A) } },
		]);
		expect(new Set(reads)).toEqual(new Set([A]));
		await loopTurn();
		await loopTurn();
		expect(rows()).toEqual([]);
		expect(run.to.filter((one) => one.text.includes(C))).toEqual([]);
	});

	it("lets an untracked blocker's row go once no Issue is read with blockers any more: no blockers is not unread", async () => {
		const run = world({ items: [] });
		run.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const blocked = [read(A, 1, [knownItem(C, { title: "lib" })])];
		run.invariant.items = blocked;
		run.later(1_000);
		run.service.githubPolled();
		await loopTurn();
		const rows = () =>
			run.store
				.rows()
				.filter((one) => one.kind === "dependency_sync")
				.map(marksText);
		const told = () => toldTo(run, ORCH, C).length;
		expect(rows()).toEqual([expect.stringContaining(`untracked blocker`)]);
		expect(told()).toBe(1);
		// GitHub read, no Issue in it: nothing blocks anything.
		run.invariant.items = [];
		run.service.githubPolled();
		await loopTurn();
		expect(rows()).toEqual([]);
		// The router ends its turn on the first: one turn per subject.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		// Blocked again: a new condition, said again.
		run.invariant.items = blocked;
		run.service.githubPolled();
		await loopTurn();
		expect(told()).toBe(2);
	});

	it("after a restart, nothing is said twice: an untracked blocker, a refused write, the refused field", async () => {
		const gh = fakeGitHub();
		const problem = () => "GitHub refused an Issue's blockedBy";
		const first = world({
			items: [],
			writeBlockedBy: gh.writeBlockedBy,
			blockedByProblem: problem,
		});
		const a = first.service.tasks.newTask({ title: "A", issue: itemAt(A) });
		const b = first.service.tasks.newTask({ title: "B", issue: itemAt(B) });
		first.store.addEdges(
			[{ from: taskRef(b.id), to: taskRef(a.id) }],
			first.clock.now(),
		);
		gh.refuse.add(B.toLowerCase());
		const items = [
			read(A, 1, [knownItem(C, { title: "lib" })]),
			read(B, 2, []),
		];
		first.invariant.items = items;
		first.later(1_000);
		first.service.githubPolled();
		await loopTurn();
		const told = (run: ReturnType<typeof world>) =>
			toldTo(run, ORCH).map((one) => one.text);
		// A refused write is DevHub's own failure, on the アプリ内通知: never
		// told to the leader, standing as long as it holds.
		const said = (run: ReturnType<typeof world>) => ({
			untracked: told(run).filter((one) => one.includes(C)).length,
			refused: [...run.notices.keys()].filter((key) =>
				key.startsWith("orchestrator:sync_refused:"),
			).length,
			field: told(run).filter((one) => one.includes("refused an Issue's"))
				.length,
		});
		expect(said(first)).toEqual({ untracked: 1, refused: 1, field: 1 });
		expect(
			told(first).filter((one) => one.includes("書けませんでした")),
		).toEqual([]);
		// Counted as the router's turns on them end.
		for (let turn = 0; turn < 3; turn += 1) first.routerDone();
		expect(said(first)).toEqual({ untracked: 1, refused: 1, field: 1 });
		const run = world({
			items: [],
			store: readBack(first),
			start: first.clock.now(),
			writeBlockedBy: gh.writeBlockedBy,
			blockedByProblem: problem,
		});
		run.invariant.items = items;
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		await loopTurn();
		// Tried again (the retry's wait is not kept), refused again: nothing
		// told again; the failure stands on this run's アプリ内通知, once.
		expect(gh.writes.length).toBeGreaterThan(1);
		expect(said(run)).toEqual({ untracked: 0, refused: 1, field: 0 });
	});

	it("is DevHub's own line: [orchestrator] events does not filter it, and it is said once", () => {
		const run = world({
			items: [] as KnownItem[],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
			events: ["*", "!devhub.*", "!devhub.dependency_sync", "!custom.*"],
		});
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		run.service.githubPolled();
		expect(
			run.to.filter((one) => one.text.includes("refused an Issue's blockedBy")),
		).toHaveLength(1);
		expect(
			run.service.events
				.recent(500)
				.filter((one) => one.event.type === "devhub.dependency_sync")
				.map((one) => one.fate),
		).toEqual(["delivered"]);
	});

	it("says what the sync could not take in, held while off, once it is on, though DevHub restarted in between", () => {
		const options = {
			items: [] as KnownItem[],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
			mode: "off" as const,
		};
		const run = world(options);
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		const told = (one: ReturnType<typeof world>) =>
			one.to.filter((to) => to.text.includes("refused an Issue's blockedBy"));
		expect(told(run)).toEqual([]);
		const again = world({
			...options,
			store: readBack(run),
			start: run.clock.now(),
		});
		again.later(1_000);
		again.service.githubPolled();
		again.service.modes.setMode("full");
		again.service.githubPolled();
		again.service.githubPolled();
		expect(told(again)).toHaveLength(1);
	});

	it("says once when GitHub refused the blockers' field, and syncs nothing", () => {
		const run = world({
			items: [],
			blockedByProblem: () => "GitHub refused an Issue's blockedBy",
		});
		run.later(1_000);
		run.service.githubPolled();
		run.service.githubPolled();
		expect(
			run.to.filter((one) => one.text.includes("refused an Issue's blockedBy")),
		).toHaveLength(1);
	});
});
