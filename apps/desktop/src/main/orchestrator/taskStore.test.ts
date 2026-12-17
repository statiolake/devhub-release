import {
	appendFileSync,
	existsSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TASKS_FILE, TaskStore, type TaskStoreIo } from "./taskStore.js";
import { gateRef, taskRef } from "../../model/plan.js";
import { EMPTY_TASKS, planOf, tasksFromJson } from "../../model/tasks.js";
import { GUESSED_SATISFIER_NOTE } from "../../model/taskMigration.js";
import { CLOSED_KEPT } from "../../model/escalationRules.js";
import {
	MARKDOWN_LIMIT,
	TASK_CLOSED_NOTE,
	type Escalation,
} from "../../model/escalations.js";
import { makeTempDir } from "../../model/testTemp.js";
import { ARCHIVE_FILE, readArchive } from "../../model/archive.js";
import { HANDLED_TROUBLES_KEPT } from "../../model/troubles.js";

function folder(files: Record<string, unknown> = {}): string {
	const dir = makeTempDir("tasks-");
	for (const [name, value] of Object.entries(files))
		writeFileSync(
			join(dir, name),
			typeof value === "string" ? value : JSON.stringify(value),
		);
	return dir;
}

describe("the task store on disk", () => {
	it("deletes a stored lane gate (lane-left:) once (version 5 to 6), and says so", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const task = store.createTask({ title: "A" }, 1);
		store.flush();
		const file = JSON.parse(
			readFileSync(join(dir, "orchestrator-tasks.json"), "utf8"),
		) as Record<string, unknown>;
		file["gates"] = [
			{
				id: 1,
				conditions: [
					{ kind: "lane-left", item: "https://github.com/acme/app/issues/1" },
				],
				by: { kind: "party", name: "human" },
				createdAt: 1,
			},
		];
		file["edges"] = [{ from: "g1", to: `t${String(task.id)}` }];
		file["nextGate"] = 2;
		// A lane gate is version 5's: version 6 has none.
		file["version"] = 5;
		writeFileSync(join(dir, "orchestrator-tasks.json"), JSON.stringify(file));
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toMatch(
			/gate=1 \(lane-left:\) deleted\./u,
		);
		expect(loaded.store.gates()).toEqual([]);
		expect(loaded.store.file.edges).toEqual([]);
		expect(
			(loaded.store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([expect.stringMatching(/gate=1 を %1 から外した: lane-left:/u)]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("takes a task's rows of the ledger with it when it is done or dropped, said or not, and keeps another's", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const done = store.createTask({ title: "A" }, 1);
		const dropped = store.createTask({ title: "B" }, 1);
		const open = store.createTask({ title: "C" }, 1);
		const row = (
			id: number,
			kind: "ci_failing" | "no_progress",
			told: number,
		) => ({
			subject: `task ${String(id)}`,
			kind,
			marks: "m",
			text: "t",
			at: 1,
			...(told === 0
				? {}
				: { rungs: [{ to: "member" as const, at: 1, text: "t" }] }),
		});
		store.setStandings(
			() => false,
			() => [
				row(done.id, "ci_failing", 1),
				row(done.id, "no_progress", 0),
				row(dropped.id, "ci_failing", 0),
				row(open.id, "ci_failing", 1),
			],
		);
		store.complete(done.id, undefined, 2);
		store.drop([dropped.id], 2);
		expect(store.standings()).toEqual([row(open.id, "ci_failing", 1)]);
		store.flush();
		expect(TaskStore.load(dir).store.standings()).toEqual([
			row(open.id, "ci_failing", 1),
		]);
	});

	it("says a stored row of the ledger that does not read, and writes the file without it", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		store.createTask({ title: "A" }, 1);
		store.flush();
		const file = JSON.parse(
			readFileSync(join(dir, "orchestrator-tasks.json"), "utf8"),
		) as Record<string, unknown>;
		file["standings"] = [
			{
				subject: "task 1",
				kind: "mystery",
				marks: "m",
				text: "t",
				at: 1,
				given: 0,
			},
		];
		writeFileSync(join(dir, "orchestrator-tasks.json"), JSON.stringify(file));
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toContain(
			'a stored row of the ledger does not read and was left out: {"subject":"task 1","kind":"mystery"',
		);
		expect(loaded.store.standings()).toEqual([]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("drops what only a conversion wrote from a file of this version, saying so, with the file as read copied aside", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		store.createTask({ title: "A" }, 1);
		store.flush();
		const path = join(dir, "orchestrator-tasks.json");
		const file = JSON.parse(readFileSync(path, "utf8")) as Record<
			string,
			unknown
		>;
		const before = JSON.stringify({ ...file, linkChecks: [] });
		writeFileSync(path, before);
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated).toEqual([
			"an empty list of link checks (linkChecks) was dropped: nothing waits on GitHub apart from the pull-request sync.",
		]);
		expect(readFileSync(`${path}.v11.migrated`, "utf8")).toBe(before);
		expect(JSON.parse(readFileSync(path, "utf8"))).not.toHaveProperty(
			"linkChecks",
		);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("converts a version-2 file once: the tasks' notices and events become the ledger's rows, their counts kept", () => {
		const task = (id: number, more: Record<string, unknown>) => ({
			id,
			title: `T${String(id)}`,
			createdAt: 1,
			updatedAt: 1,
			agents: [],
			links: [],
			...more,
		});
		const dir = folder({
			[TASKS_FILE]: {
				version: 2,
				nextTask: 4,
				nextEscalation: 8,
				nextGate: 1,
				tasks: [
					task(1, {
						notices: [
							{
								kind: "stalled",
								marks: "f1",
								text: "止まっている",
								at: 2,
								turns: 2,
								raised: 7,
							},
							{
								kind: "question",
								marks: "member_question agent=a request=r",
								text: "質問",
								at: 3,
								turns: 1,
								answered: 4,
							},
							{ kind: "mystery", marks: "m", text: "t", at: 1, turns: 0 },
						],
						events: [
							{
								key: "review_comments acme/app#9",
								text: "未解決 3",
								at: 4,
								count: 3,
								delivered: 5,
							},
							{ key: "workflow_check acme/app#1", text: "直した", at: 6 },
							{ text: "鍵がない", at: 1 },
						],
					}),
					task(2, {
						done: { at: 5 },
						notices: [
							{ kind: "stalled", marks: "f", text: "t", at: 1, turns: 1 },
						],
						events: [{ key: "ci_failing x@y", text: "t", at: 1 }],
					}),
					task(3, {}),
				],
				escalations: [],
				gates: [],
				edges: [],
			},
		});
		const { store, refused, migrated } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		expect(migrated?.join(" ")).toContain("version 11");
		expect(migrated?.join(" ")).toContain(
			'a stored row of the ledger does not read and was left out: {"subject":"task 1","text":"鍵がない"',
		);
		expect(migrated?.join(" ")).toContain(
			'a stored row of the ledger does not read and was left out: {"subject":"task 1","kind":"mystery"',
		);
		// Version 9: stalled is no_progress, read again (dropped); what was
		// said is its first responder's rung, told; the turn-end workflow
		// check is gone (dropped).
		expect(store.standings()).toEqual([
			{
				subject: "task 1",
				kind: "question",
				marks: "member_question agent=a request=r",
				text: "質問",
				at: 3,
				// Answered by the person (version 6's `answered`): version 7
				// keeps no such mark; the answer went to the leader, and the
				// count starts again.
			},
			{
				subject: "task 1",
				kind: "review_comments",
				marks: "acme/app#9",
				text: "未解決 3",
				at: 4,
				count: 3,
				rungs: [{ to: "member", at: 4, text: "未解決 3" }],
			},
		]);
		expect(migrated?.join(" ")).toContain(
			"a stalled row (task 1 f1) was dropped",
		);
		expect(migrated?.join(" ")).toContain(
			"a workflow_check row (task 1 acme/app#1) was dropped",
		);
		expect(store.task(1)).not.toHaveProperty("notices");
		expect(store.task(1)).not.toHaveProperty("events");
		expect(existsSync(join(dir, `${TASKS_FILE}.v2.migrated`))).toBe(true);
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.standings()).toEqual(store.standings());
	});

	it("converts a version-3 file once: the member's report keeps the task, DevHub's others go on about no task (their conditions naming it), under their numbers; its closed ones go", () => {
		const trouble = (id: number, more: Record<string, unknown>) => ({
			id,
			taskId: 1,
			title: "DevHub の不具合: カード",
			question: { markdown: "q", at: 2 },
			links: [],
			origin: "devhub",
			kind: "devhub_bug",
			createdAt: 2,
			...more,
		});
		const dir = folder({
			[TASKS_FILE]: {
				version: 3,
				nextTask: 2,
				nextEscalation: 14,
				nextGate: 1,
				tasks: [
					{
						id: 1,
						title: "T1",
						createdAt: 1,
						updatedAt: 1,
						agents: [],
						links: [],
					},
				],
				escalations: [
					trouble(6, { subject: "notice stalled %1" }),
					trouble(7, { subject: "github-unread linked-cards" }),
					trouble(8, { subject: "card-read %1" }),
					trouble(9, { kind: "no_profile" }),
					trouble(10, { kind: "proceed", origin: "member" }),
					trouble(11, {
						kind: "permission",
						title: "権限の確認: W",
						prompt: { agentId: "w1", requestId: "r1" },
					}),
					trouble(12, {
						kind: "member_question",
						prompt: { agentId: "w1", requestId: "q1" },
					}),
					trouble(13, { subject: "x", withdrawn: { at: 3 } }),
				],
				standings: [
					{
						subject: "task 1",
						kind: "stalled",
						marks: "f",
						text: "止まっている",
						at: 2,
						given: 2,
						raised: 6,
					},
					{
						subject: "task 1",
						kind: "question",
						marks: "member_question agent=w1 request=q1",
						text: "W が質問して待っている",
						at: 2,
						given: 2,
						raised: 12,
					},
					{
						subject: "devhub",
						kind: "github_unread",
						marks: "d1",
						text: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
						at: 2,
						given: 1,
					},
				],
				gates: [],
				edges: [],
			},
		});
		const { store, refused, migrated } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		expect(migrated?.join(" ")).toContain("converted to version 11");
		// Version 7: one store. The member's report keeps the task, under its
		// number; what DevHub had on the board about the task (a notice
		// turned to the person, a card it could not read, a CLI's permission
		// prompt, a forwarded question) goes on about no task, its
		// condition naming the task, under its number; the cards about no
		// task are an escalation of their own. No usable profile is the
		// fork pool's to say again; the closed one goes. Version 8: each
		// open one about no task is on a tracking task of its own.
		// Version 9: DevHub's bugs (!6, !8) are troubles, separate on
		// their tracking tasks; the unread cards (!7) are DevHub's own
		// failure on the アプリ内通知 now, read again: dropped (its tracking
		// task, empty, closes on the first pass, `#closeTracking`).
		expect(store.escalations().map((one) => one.id)).toEqual([10, 11, 12]);
		const by = new Map(store.escalations().map((one) => [one.id, one]));
		const tracking = (taskId: number) =>
			store.task(taskId)?.tracking === true ? taskId : undefined;
		expect(store.task(3)?.title).toBe(
			"タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
		);
		expect(migrated?.join(" ")).toContain(
			"!7 「タスクがリンクする 1 枚のカードを GitHub から読めていない」 (github_unread) was dropped: an unread card is an in-app notice now",
		);
		expect(by.get(10)).toMatchObject({
			taskId: 1,
			origin: "member",
			kind: "question",
		});
		expect(by.get(10)).not.toHaveProperty("condition");
		expect(
			[11, 12].map((id) => [
				tracking(by.get(id)!.taskId),
				by.get(id)?.condition,
			]),
		).toEqual([
			[
				5,
				{ subject: "task 1", kind: "permission", marks: "agent=w1 request=r1" },
			],
			[
				6,
				{
					subject: "task 1",
					kind: "question",
					marks: "member_question agent=w1 request=q1",
				},
			],
		]);
		expect(
			store
				.troubles()
				.map((one) => [one.id, tracking(one.taskId), one.blocking, one.origin]),
		).toEqual([
			[1, 2, false, "devhub"],
			[2, 4, false, "devhub"],
		]);
		expect(migrated?.join(" ")).toContain(
			"DevHub's !6 goes on about no task beside !10 (one shown per task)",
		);
		expect(migrated?.join(" ")).toContain(
			"!6 「DevHub の不具合: %1 の stalled がリーダーの 2 回の番で片づかない」, an open DevHub bug, is bug 1 now (devhub, separate on %2)",
		);
		// The ledger keeps the rows the leader is told of, off the board:
		// stalled is no_progress now, read again; what was said is its
		// first responder's rung.
		expect(store.standings()).toEqual([
			{
				subject: "task 1",
				kind: "question",
				marks: "member_question agent=w1 request=q1",
				text: "W が質問して待っている",
				at: 2,
				rungs: [{ to: "leader", at: 2, text: "W が質問して待っている" }],
			},
		]);
		// The board's count goes on from where it was.
		expect(store.nextEscalationId).toBe(14);
		expect(existsSync(join(dir, `${TASKS_FILE}.v3.migrated`))).toBe(true);
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.standings()).toEqual(store.standings());
	});

	it("converts version 4's lists for the main leader into one-off rows of the ledger, once", () => {
		const dir = folder();
		// A version 4 file as DevHub wrote it: a gate taken off and a link
		// change kept for the main leader, beside a row of the ledger.
		writeFileSync(
			join(dir, TASKS_FILE),
			JSON.stringify({
				version: 4,
				nextTask: 2,
				nextEscalation: 1,
				tasks: [
					{
						id: 1,
						title: "A",
						rev: 1,
						premiseRev: 1,
						createdAt: 1,
						updatedAt: 1,
					},
				],
				escalations: [],
				gates: [],
				nextGate: 4,
				edges: [],
				gateNotices: [
					"gate=3 を %1 から外した: カードがもうブロックされていない",
				],
				linkNotices: ["- %1「A」: リンクのラベルを外した (1 件)"],
				standings: [
					{
						subject: "task 1",
						kind: "stalled",
						marks: "",
						text: "止まっている",
						at: 1,
						given: 1,
					},
				],
			}),
		);
		const { store, migrated } = TaskStore.load(dir, undefined, 50);
		expect(migrated?.join(" ")).toContain("converted to version 11");
		expect(store.file.version).toBe(11);
		expect(store.file).not.toHaveProperty("gateNotices");
		expect(store.file).not.toHaveProperty("linkNotices");
		// Version 9: stalled is no_progress, read again (dropped); a row
		// never said has no rung.
		expect(store.standings()).toEqual([
			{
				subject: "devhub",
				kind: "gate_removed",
				marks: "gate=3 を %1 から外した: カードがもうブロックされていない",
				text: "gate=3 を %1 から外した: カードがもうブロックされていない",
				at: 50,
			},
			{
				subject: "devhub",
				kind: "links_changed",
				marks: "- %1「A」: リンクのラベルを外した (1 件)",
				text: "- %1「A」: リンクのラベルを外した (1 件)",
				at: 50,
			},
		]);
		expect(migrated?.join(" ")).toContain(
			"a stalled row (task 1 ) was dropped",
		);
		expect(existsSync(join(dir, `${TASKS_FILE}.v4.migrated`))).toBe(true);
		const again = TaskStore.load(dir, undefined, 60);
		expect(again.migrated).toBeUndefined();
		expect(again.store.standings()).toEqual(store.standings());
	});

	it("numbers DevHub's escalations in the one number space, and keeps their numbers", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const first = store.nextEscalationId;
		const raise = (marks: string) =>
			store.raiseByDevhub(
				{
					condition: { subject: "devhub", kind: "github_unread", marks },
					title: "未読",
					markdown: "カードを読めていない",
				},
				1,
			);
		const unread = raise("cards");
		expect(unread.kind).toBe("raised");
		expect(unread.escalation.id).toBe(first);
		// The same condition stands: nothing new, no number taken.
		expect(raise("cards").kind).toBe("stands");
		expect(store.nextEscalationId).toBe(first + 1);
		expect(raise("other").escalation.id).toBe(first + 1);
		store.flush();
		const again = TaskStore.load(dir).store;
		expect(again.escalation(first)?.condition).toEqual({
			subject: "devhub",
			kind: "github_unread",
			marks: "cards",
		});
		expect(again.nextEscalationId).toBe(first + 2);
	});

	it("starts empty with nothing there, and keeps every change", () => {
		const dir = folder();
		const { store, refused, migrated } = TaskStore.load(dir);
		expect([refused, migrated]).toEqual([undefined, undefined]);
		const task = store.createTask({ title: "A" }, 1);
		store.raise(
			{
				taskId: task.id,
				title: "q",
				markdown: "b",
				origin: "leader",
				kind: "question",
				recommendation: { text: "r", reversible: true },
			},
			2,
		);
		// Written once the burst is over (`TASKS_WRITE_DELAY_MS`), or now.
		store.flush();
		const again = TaskStore.load(dir).store;
		expect(again.tasks().map((one) => one.title)).toEqual(["A"]);
		expect(again.escalations()).toHaveLength(1);
		expect(again.nextEscalationId).toBe(2);
	});

	it("converts the files from before tasks once, and moves them aside", () => {
		const dir = folder({
			"escalations.json": {
				version: 1,
				next: 2,
				escalations: [
					{
						id: 1,
						title: "移行",
						entries: [{ role: "orchestrator", markdown: "?", at: 1 }],
						agents: [],
						links: [],
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
			"orchestrator-memos.json": {
				version: 2,
				memos: [{ subject: "esc 1", text: "次", at: 2 }],
			},
			"orchestrator-kept.json": { version: 1, kept: {} },
			"orchestrator-priorities.json": { version: 1, priorities: {} },
		});
		const { store, migrated } = TaskStore.load(dir, undefined, 5);
		expect(migrated?.join(" ")).toMatch(
			/converted to 1 tasks \(1 open\) and 1 escalations/u,
		);
		expect(store.task(1)).toMatchObject({ title: "移行" });
		expect(store.task(1)).not.toHaveProperty("memo");
		expect(readdirSync(dir).toSorted()).toEqual([
			"escalations.json.migrated",
			"orchestrator-kept.json.migrated",
			"orchestrator-memos.json.migrated",
			"orchestrator-priorities.json.migrated",
			TASKS_FILE,
		]);
		// Once: loaded again, it is the tasks file.
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("leaves a version-2 file where it was when its conversion cannot be written, says so, and converts it at the next start", () => {
		const v2 = {
			version: 2,
			nextTask: 3,
			nextEscalation: 1,
			nextGate: 1,
			tasks: [
				{
					id: 1,
					title: "A",
					createdAt: 1,
					updatedAt: 1,
					agents: [],
					links: [],
					events: [{ key: "ci_failing x@y", text: "CI", at: 2 }],
				},
				{
					id: 2,
					title: "B",
					createdAt: 1,
					updatedAt: 1,
					agents: [],
					links: [],
					done: { at: 3 },
					events: [{ key: "conflict z", text: "衝突", at: 2 }],
				},
			],
			escalations: [],
			gates: [],
			edges: [],
		};
		const dir = folder({ [TASKS_FILE]: v2 });
		const path = join(dir, TASKS_FILE);
		const before = readFileSync(path, "utf8");
		const full = new Error("ENOSPC: no space left on device");
		let broken = true;
		const failing = (on: string): TaskStoreIo => ({
			exists: existsSync,
			read: (at) => readFileSync(at, "utf8"),
			write: (at, text) => {
				if (broken && at === on) throw full;
				writeFileSync(at, text);
			},
			append: (at, text) => {
				appendFileSync(at, text);
			},
			moveAside: () => {
				throw new Error("nothing is moved aside");
			},
		});
		const aside = `${path}.v2.migrated`;
		// The converted file not written, then the copy aside not written.
		for (const on of [path, aside]) {
			broken = true;
			rmSync(aside, { force: true });
			const { store, refused, migrated } = TaskStore.load(dir, failing(on));
			expect(refused).toContain("変換したものを書けませんでした (ENOSPC");
			expect(refused).toContain("次の起動でまた変換します");
			// What the conversion did is said all the same; the copy aside
			// is said as what precedes the write, not as done.
			expect(migrated?.join(" ")).toContain("version 11");
			expect(migrated?.join(" ")).toContain(
				"before the converted one is written",
			);
			expect(readFileSync(path, "utf8")).toBe(before);
			// The session runs on what was read, a done task's rows gone.
			expect(store.standings()).toEqual([
				expect.objectContaining({ subject: "task 1", kind: "ci_failing" }),
			]);
			expect(store.tasks().map((one) => one.id)).toEqual([1]);
			// Nothing changes, nothing is written: quitting leaves the old file.
			store.flush();
			expect(readFileSync(path, "utf8")).toBe(before);
			// The next change is written, the old file copied aside first,
			// whichever write had failed.
			broken = false;
			rmSync(aside, { force: true });
			store.setPinned(1, true);
			store.flush();
			expect(readFileSync(aside, "utf8")).toBe(before);
			expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(11);
			writeFileSync(path, before);
		}
		rmSync(aside, { force: true });
		const next = TaskStore.load(dir);
		expect(next.refused).toBeUndefined();
		expect(next.migrated?.join(" ")).toContain("version 11");
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(11);
		expect(readFileSync(aside, "utf8")).toBe(before);
	});

	it("moves a file that does not read aside, and says so", () => {
		const dir = folder({ [TASKS_FILE]: "{ not json" });
		const { store, refused } = TaskStore.load(dir);
		expect(refused).toMatch(/を読めませんでした/u);
		expect(store.tasks()).toEqual([]);
		expect(readFileSync(join(dir, `${TASKS_FILE}.corrupt`), "utf8")).toBe(
			"{ not json",
		);
	});

	it("tells its listeners after each change", () => {
		const store = TaskStore.inMemory();
		let told = 0;
		store.onChange(() => (told += 1));
		const task = store.createTask({ title: "A" }, 1);
		store.edit(task.id, { title: "B" }, 2);
		store.complete(task.id, undefined, 3);
		expect(told).toBe(3);
	});

	it("converts a version-1 file once on load: the old one copied aside, the waits made gates and edges, its notices and events the ledger's rows", () => {
		const dir = folder();
		const path = join(dir, TASKS_FILE);
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				nextTask: 3,
				nextEscalation: 1,
				tasks: [
					{
						id: 1,
						title: "A",
						status: "in_progress",
						links: [],
						agents: [],
						createdAt: 1,
						updatedAt: 1,
						notices: [
							{ kind: "stalled", marks: "f", text: "止まる", at: 3, turns: 1 },
						],
						events: [
							{ key: "conflict acme/app#5", text: "衝突", at: 4, delivered: 5 },
						],
					},
					{
						id: 2,
						title: "B",
						status: "waiting",
						until: [{ kind: "task-done", task: 1 }],
						checkAt: 50,
						links: [],
						agents: [],
						createdAt: 2,
						updatedAt: 2,
					},
				],
				escalations: [],
			}),
		);
		const { store, migrated } = TaskStore.load(dir, undefined, 10);
		expect(migrated?.join(" ")).toMatch(
			/converted to the plan and the ledger \(version 11\): no stored status, 1 gates and 2 edges/u,
		);
		expect(existsSync(`${path}.v1.migrated`)).toBe(true);
		// Version 9: stalled is no_progress, read again (dropped, said once);
		// what was said is its member's rung, told.
		expect(store.standings()).toEqual([
			{
				subject: "task 1",
				kind: "conflict",
				marks: "acme/app#5",
				text: "衝突",
				at: 4,
				rungs: [{ to: "member", at: 4, text: "衝突" }],
			},
		]);
		expect(
			migrated?.filter((line) => line.includes('"kind":"stalled"')),
		).toEqual([]);
		expect(migrated?.join(" ")).toContain(
			"a stalled row (task 1 f) was dropped",
		);
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(11);
		expect(store.file.edges).toEqual([
			{ from: "t1", to: "t2" },
			{ from: "g1", to: "t2" },
		]);
		// Read again: as it is, nothing converted twice.
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("places a task in the plan when it is made, refusing a cycle whole", () => {
		const store = TaskStore.inMemory();
		store.createTask({ title: "A" }, 1);
		const b = store.createTask(
			{ title: "B", after: ["t1"], deadline: 10 * 3_600_000 },
			2,
		);
		expect(store.file.edges).toEqual([{ from: "t1", to: "t2" }]);
		expect(b.deadline).toMatchObject({ setAt: 2, weight0: 4 * 3_600_000 });
		expect(() =>
			store.createTask({ title: "C", after: ["t2"], before: ["t1"] }, 3),
		).toThrow(/循環になります/u);
		expect(store.tasks()).toHaveLength(2);
	});
});

describe("version 6 to 7: one store of escalations (the simulated-use fixture's shapes)", () => {
	const WORKER = "a1b2c3d4-0000-4000-8000-000000000001";
	/** A version 6 file: an escalation, a CLI prompt, DevHub's alarms. */
	const v6 = () => ({
		version: 6,
		nextTask: 3,
		nextEscalation: 12,
		nextGate: 1,
		tasks: [
			{
				id: 1,
				title: "移行",
				rev: 1,
				premiseRev: 1,
				pulls: [],
				agents: [{ agentId: WORKER, name: "W", sessions: [], boundAt: 1 }],
				createdAt: 1,
				updatedAt: 1,
			},
			{
				id: 2,
				title: "掃除",
				rev: 1,
				premiseRev: 1,
				pulls: [],
				agents: [],
				createdAt: 1,
				updatedAt: 1,
			},
		],
		escalations: [
			{
				id: 1,
				taskId: 1,
				title: "鍵が要る",
				question: { markdown: "本文", at: 2 },
				links: [],
				origin: "member",
				kind: "blocked_by_mechanism",
				agentId: WORKER,
				createdAt: 2,
				workflowState: "Implementation",
			},
		],
		standings: [
			// A CLI's permission prompt on task 1's member, on the board.
			{
				subject: "task 1",
				kind: "permission",
				marks: `agent=${WORKER} request=r1`,
				text: "権限の確認: W\nrm -rf build",
				at: 3,
				given: 0,
				board: 4,
			},
			// DevHub's alarm: no usable profile, on the board.
			{
				subject: "devhub",
				kind: "no_profile",
				marks: "purpose=member",
				text: "使えるプロファイルがない\nmember",
				at: 4,
				given: 0,
				board: 5,
			},
			// A notice turned to the person, on task 2.
			{
				subject: "task 2",
				kind: "start_member",
				marks: "none",
				text: "担当がいない",
				at: 5,
				given: 2,
				board: 7,
			},
			// A failure the person answered: its row goes with the board.
			{
				subject: "devhub",
				kind: "devhub_bug",
				marks: "card_read acme/app#5",
				text: "カードを読めない",
				at: 6,
				given: 0,
				board: 8,
				answered: 9,
			},
		],
		pastAlarms: [
			{
				row: {
					subject: "devhub",
					kind: "github_unread",
					marks: "https://github.com/acme/app/issues/1",
					text: "カードを読めない",
					at: 1,
					given: 0,
					board: 3,
				},
				withdrawn: { at: 2, note: "1 時間経過: 状況を再確認" },
			},
		],
	});

	it("converts once: every shape under its number on one board, DevHub's beside the task's shown one about no task, the old file copied aside; strict thereafter", () => {
		const dir = folder({ [TASKS_FILE]: v6() });
		const { store, migrated } = TaskStore.load(dir);
		expect(migrated?.join(" ")).toContain("converted to version 11");
		expect(existsSync(join(dir, `${TASKS_FILE}.v6.migrated`))).toBe(true);
		const by = new Map(store.escalations().map((one) => [one.id, one]));
		// Version 8: the closed one about no task (!3) goes, said. Version 9:
		// no usable profile (!5) is an アプリ内通知, read again (dropped); the
		// notice turned to the person (!7) is the master's rung, a trouble.
		expect([...by.keys()].sort((a, b) => a - b)).toEqual([1, 4]);
		expect(migrated?.join(" ")).toContain(
			"!3 「カードを読めない」 was closed and about no task: dropped",
		);
		// The member's keeps task 1's slot; the prompt goes on about no
		// task, under its number, its condition naming task 1.
		expect(by.get(1)).toMatchObject({ origin: "member", taskId: 1 });
		expect(by.get(1)).not.toHaveProperty("workflowState");
		expect(by.get(4)).toMatchObject({
			origin: "devhub",
			kind: "question",
			condition: {
				subject: "task 1",
				kind: "permission",
				marks: `agent=${WORKER} request=r1`,
			},
		});
		expect(store.task(by.get(4)!.taskId)).toMatchObject({
			id: 3,
			tracking: true,
			title: "権限の確認: W を追跡",
		});
		expect(migrated?.join(" ")).toContain(
			"DevHub's !4 goes on about no task beside !1",
		);
		expect(migrated?.join(" ")).toContain(
			"!4 「権限の確認: W」 was open about no task: it is on its tracking task %3",
		);
		expect(migrated?.join(" ")).toContain(
			"!5 「使えるプロファイルがない」 (no_profile) was dropped: no usable profile is an in-app notice now",
		);
		// The notice turned to the person: a trouble raised by rule,
		// blocking task 2; the notice stays the leader's row, its rung told.
		expect(store.troubles()).toEqual([
			expect.objectContaining({
				id: 1,
				taskId: 2,
				blocking: true,
				origin: "rule",
				ladder: { subject: "task 2", kind: "start_member", marks: "none" },
			}),
		]);
		expect(store.standings()).toEqual([
			{
				subject: "task 2",
				kind: "start_member",
				marks: "none",
				text: "担当がいない",
				at: 5,
				rungs: [{ to: "leader", at: 5, text: "担当がいない" }],
			},
		]);
		expect(store.nextEscalationId).toBe(12);
		store.flush();
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.escalations()).toEqual(store.escalations());
		// A version 8 file with a version 6 field is refused, saying so.
		const raw = JSON.parse(
			readFileSync(join(dir, TASKS_FILE), "utf8"),
		) as Record<string, unknown>;
		expect(() => tasksFromJson({ ...raw, pastAlarms: [] })).toThrow(
			/`pastAlarms`, which version 7 keeps as escalations/u,
		);
	});

	it("never loses the file for one row: a title made one line, an empty unread-cards row given words, a row that would not read left out, said", () => {
		const row = (more: Record<string, unknown>) => ({
			subject: "devhub",
			marks: "x",
			at: 4,
			given: 0,
			...more,
		});
		const dir = folder({
			[TASKS_FILE]: {
				...v6(),
				escalations: [],
				standings: [
					// A CLI's words with a bell and a tab on the first line.
					row({
						subject: "task 1",
						kind: "permission",
						marks: `agent=${WORKER} request=r9`,
						text: "権限の確認:\u0007 W\tが rm を\nrm -rf build",
						board: 4,
					}),
					// Unread cards, recorded with no words.
					row({ kind: "github_unread", text: "", board: 5 }),
					// A failure whose words are past what an escalation holds.
					row({
						kind: "devhub_bug",
						text: `壊れた\n${"x".repeat(MARKDOWN_LIMIT + 10)}`,
						board: 6,
					}),
				],
				pastAlarms: [],
			},
		});
		const { store, migrated, refused } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		const by = new Map(store.escalations().map((one) => [one.id, one]));
		// Version 9: the unread cards (!5) are DevHub's own failure on the
		// アプリ内通知, read again: dropped, said.
		expect([...by.keys()].sort((a, b) => a - b)).toEqual([4]);
		expect(by.get(4)?.title).toBe("権限の確認: W が rm を");
		expect(migrated?.join(" ")).toContain(
			"!5 「GitHub のカードを読めていない」 was open about no task",
		);
		expect(migrated?.join(" ")).toContain(
			"!5 「GitHub のカードを読めていない」 (github_unread) was dropped",
		);
		expect(migrated?.join(" ")).toContain(
			'the board\'s "devhub_bug" row (!6) did not make an escalation and was left out',
		);
	});
});

describe('every escalation is on a task (docs/orchestrator.md, "Tracking tasks")', () => {
	const asked = (marks: string, taskId?: number) => ({
		...(taskId === undefined ? {} : { taskId }),
		condition: { subject: "devhub", kind: "permission", marks },
		title: `権限 ${marks}`,
		markdown: "rm を実行してよいか",
	});

	it("puts DevHub's raise that names no task on a tracking task of its own, one per escalation, with no made-up deadline", () => {
		const store = TaskStore.inMemory();
		const a = store.raiseByDevhub(asked("a"), 1);
		const b = store.raiseByDevhub(asked("b"), 1);
		expect(a.kind).toBe("raised");
		expect(b.kind).toBe("raised");
		const [first, second] = [a, b].map((one) =>
			store.requireTask(one.escalation.taskId),
		);
		expect(first).toMatchObject({ tracking: true, title: "権限 a を追跡" });
		expect(second).toMatchObject({ tracking: true, title: "権限 b を追跡" });
		expect(first!.id).not.toBe(second!.id);
		// A deadline only when one is given: DevHub never invents one.
		expect(first!.deadline).toBeUndefined();
	});

	it("puts it on its task, beside what stands there, its condition still naming the task (nothing retreats to a tracking task)", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const on = store.raiseByDevhub(asked("a", task.id), 2);
		expect(on.escalation.taskId).toBe(task.id);
		const beside = store.raiseByDevhub(asked("b", task.id), 2);
		expect(beside.escalation.taskId).toBe(task.id);
		expect(store.tasks().filter((one) => one.tracking === true)).toEqual([]);
		expect(store.escalationsOf(task.id).map((one) => one.id)).toEqual([
			on.escalation.id,
			beside.escalation.id,
		]);
		expect(beside.escalation.condition?.marks).toBe("b");
	});

	it("withdraws a task's open escalations and its draft with it when it is done or dropped", () => {
		const store = TaskStore.inMemory();
		const done = store.createTask({ title: "done" }, 1);
		const dropped = store.createTask({ title: "dropped" }, 1);
		const shown = store.raiseByDevhub(asked("a", done.id), 2).escalation;
		const draft = store.raise(
			{
				taskId: dropped.id,
				title: "q",
				markdown: "b",
				origin: "leader",
				kind: "question",
				recommendation: { text: "r", reversible: true },
			},
			2,
		);
		store.complete(done.id, undefined, 3);
		store.drop([dropped.id], 4);
		expect(store.escalation(shown.id)?.withdrawn).toEqual({
			at: 3,
			note: TASK_CLOSED_NOTE,
		});
		expect(store.escalation(draft.id)?.withdrawn).toEqual({
			at: 4,
			note: TASK_CLOSED_NOTE,
		});
		expect(
			store.escalations().filter((one) => one.withdrawn === undefined),
		).toEqual([]);
	});

	it("never stores one on no task: a DevHub bug, thrown, the store unchanged", () => {
		const task = {
			id: 1,
			title: "A",
			rev: 1,
			premiseRev: 1,
			pulls: [],
			agents: [],
			createdAt: 0,
			updatedAt: 0,
		};
		const one = {
			id: 1,
			title: "タスクなし",
			question: { markdown: "x", at: 0 },
			links: [],
			createdAt: 0,
			origin: "devhub",
			kind: "question",
		};
		expect(() =>
			TaskStore.inMemory({
				...EMPTY_TASKS,
				nextTask: 2,
				nextEscalation: 2,
				tasks: [task],
				escalations: [one as unknown as Escalation],
			}).createTask({ title: "B" }, 1),
		).toThrow(/^DevHub bug: escalation !1 is on no task/u);
	});

	it("converts a version-7 file once: an open one about no task gets a tracking task, a closed one goes, one open on a task gone is withdrawn, each said", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const open = store.createTask({ title: "open" }, 1);
		store.raise(
			{
				taskId: open.id,
				title: "q",
				markdown: "b",
				origin: "leader",
				kind: "question",
				recommendation: { text: "r", reversible: true },
			},
			2,
		);
		store.flush();
		const path = join(dir, TASKS_FILE);
		const file = JSON.parse(readFileSync(path, "utf8")) as Record<
			string,
			unknown
		>;
		const base = (file["escalations"] as Record<string, unknown>[])[0]!;
		const { taskId: _taskId, draft: _draft, ...untasked } = base;
		void _taskId;
		void _draft;
		const answer = { markdown: "はい", at: 5 };
		file["version"] = 7;
		file["nextEscalation"] = 5;
		file["escalations"] = [
			{ ...base, answer, draft: undefined },
			{
				...untasked,
				id: 2,
				title: "DevHub の不具合: 壊れた",
				kind: "devhub_bug",
				origin: "devhub",
				recommendation: undefined,
				question: { markdown: "x", at: 2, options: ["リトライ"] },
				condition: { subject: "devhub", kind: "devhub_bug", marks: "x" },
			},
			{ ...untasked, id: 3, title: "閉じた", answer },
			{ ...untasked, id: 4, title: "消えたタスク", taskId: 99 },
		];
		// The leader's answer names the one about no task: named on its
		// tracking task now.
		(file["tasks"] as Record<string, unknown>[])[0]!["escalationAnswers"] = [
			{
				escalation: 1,
				at: 5,
				title: "q",
				answers: [{ text: "はい" }],
				others: [
					{ id: 2, title: "DevHub の不具合: 壊れた" },
					{ id: 3, title: "閉じた" },
				],
			},
		];
		writeFileSync(path, JSON.stringify(file));
		const loaded = TaskStore.load(dir, undefined, 10);
		expect(loaded.refused).toBeUndefined();
		const now = loaded.store;
		expect(now.file.version).toBe(11);
		// Version 9: DevHub's bug (!2) is a trouble, separate on its
		// tracking task.
		expect(now.escalation(2)).toBeUndefined();
		const [tracked] = now.troubles();
		expect(tracked).toMatchObject({
			blocking: false,
			origin: "devhub",
			title: "DevHub の不具合: 壊れた",
		});
		expect(now.requireTask(tracked!.taskId)).toMatchObject({
			tracking: true,
			title: "DevHub の不具合: 壊れた を追跡",
		});
		expect(now.escalation(3)).toBeUndefined();
		expect(now.escalation(4)?.withdrawn).toEqual({
			at: 10,
			note: TASK_CLOSED_NOTE,
		});
		// The answer named it on its tracking task (version 8); no
		// escalation now, it names it no more (version 9).
		expect(now.requireTask(open.id).escalationAnswers?.[0]?.others).toEqual([]);
		const said = loaded.migrated?.join(" ") ?? "";
		expect(said).toContain(
			`!2 「DevHub の不具合: 壊れた」 was open about no task: it is on its tracking task %${String(tracked!.taskId)}`,
		);
		expect(said).toContain(
			`answer for the leader named !2, no escalation now: left out of what it names.`,
		);
		expect(said).toContain(
			"!3 「閉じた」 was closed and about no task: dropped",
		);
		expect(said).toContain(
			"!4 「消えたタスク」 was open on %99, which is not open: withdrawn with it.",
		);
		expect(said).toContain("named !3, about no task and dropped");
		expect(existsSync(`${path}.v7.migrated`)).toBe(true);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("converts a version-8 file once: a row said is told on its first responder's rung, rows and escalations of what is gone are dropped, an open DevHub bug is a trouble, each said", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const open = store.createTask({ title: "open" }, 1);
		store.raise(
			{
				taskId: open.id,
				title: "q",
				markdown: "b",
				origin: "leader",
				kind: "question",
				recommendation: { text: "r", reversible: true },
			},
			2,
		);
		store.flush();
		const path = join(dir, TASKS_FILE);
		const file = JSON.parse(readFileSync(path, "utf8")) as Record<
			string,
			unknown
		>;
		const base = (file["escalations"] as Record<string, unknown>[])[0]!;
		const subject = `task ${String(open.id)}`;
		file["version"] = 8;
		file["nextEscalation"] = 4;
		file["escalations"] = [
			// Stored under the kind it had then: read as what it is now.
			{ ...base, kind: "proceed", draft: undefined },
			{
				...base,
				id: 2,
				draft: undefined,
				title: "DevHub が CI を読み違えた",
				kind: "devhub_bug",
				recommendation: undefined,
			},
			{
				...base,
				id: 3,
				draft: undefined,
				title: "カードを読めない",
				kind: "observed",
				origin: "devhub",
				recommendation: undefined,
				condition: { subject, kind: "github_unread", marks: "cards" },
			},
		];
		file["standings"] = [
			{
				subject,
				kind: "ci_failing",
				marks: "pr1@abc",
				text: "CI が落ちている",
				at: 3,
				given: 1,
			},
			{
				subject,
				kind: "stalled",
				marks: "fp",
				text: "止まっている",
				at: 3,
				given: 2,
			},
		];
		(file["tasks"] as Record<string, unknown>[])[0]!["nag"] = {
			count: 1,
			fingerprint: "fp",
		};
		writeFileSync(path, JSON.stringify(file));
		const loaded = TaskStore.load(dir, undefined, 10);
		expect(loaded.refused).toBeUndefined();
		const now = loaded.store;
		expect(now.file.version).toBe(11);
		expect(now.standings()).toEqual([
			{
				subject,
				kind: "ci_failing",
				marks: "pr1@abc",
				text: "CI が落ちている",
				at: 3,
				rungs: [{ to: "member", at: 3, text: "CI が落ちている" }],
			},
		]);
		expect(now.escalation(1)?.kind).toBe("question");
		expect(now.escalation(2)).toBeUndefined();
		expect(now.escalation(3)).toBeUndefined();
		expect(now.troubles()).toEqual([
			expect.objectContaining({
				id: 1,
				taskId: open.id,
				blocking: true,
				origin: "agent",
				title: "DevHub が CI を読み違えた",
			}),
		]);
		expect(now.requireTask(open.id)).not.toHaveProperty("nag");
		const said = loaded.migrated?.join(" ") ?? "";
		expect(said).toContain("converted to version 11");
		expect(said).toContain(
			`a ci_failing row (${subject}) said 1 time(s): its member's rung is told.`,
		);
		expect(said).toContain("a stalled row (");
		expect(said).toContain(
			`!2 「DevHub が CI を読み違えた」, an open DevHub bug, is bug 1 now (agent, blocking %${String(open.id)}).`,
		);
		expect(said).toContain(
			"!3 「カードを読めない」 (github_unread) was dropped",
		);
		expect(said).toContain(`%${String(open.id)}'s nag was dropped`);
		expect(existsSync(`${path}.v8.migrated`)).toBe(true);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});
});

describe("the closed escalations kept: the last CLOSED_KEPT", () => {
	it("drops the oldest closed past the limit, never a pending one, and says why when one is asked for", () => {
		const store = TaskStore.inMemory();
		const raise = (n: number) =>
			store.raiseByDevhub(
				{
					condition: {
						subject: "devhub",
						kind: "devhub_bug",
						marks: `x${String(n)}`,
					},
					title: `不具合 ${String(n)}`,
					markdown: "失敗した",
				},
				n,
			).escalation;
		const standing = raise(0);
		const closed: number[] = [];
		for (let n = 1; n <= CLOSED_KEPT + 2; n += 1) {
			const one = raise(n);
			store.withdraw(one.id, "済んだ", 1_000 + n);
			closed.push(one.id);
		}
		const ids = store.escalations().map((one) => one.id);
		expect(ids).toContain(standing.id);
		expect(ids).not.toContain(closed[0]);
		expect(ids).not.toContain(closed[1]);
		for (const id of closed.slice(2)) expect(ids).toContain(id);
		// What left is in the archive (#207): asked for, it is what it was.
		expect(() => store.requireEscalation(closed[0]!)).toThrow(
			new RegExp(
				`^!${String(closed[0])} 「不具合 1」 \\(%\\d+\\): .+ に withdrawn で閉じました。閉じたものは読むだけで、何も変えていません`,
				"u",
			),
		);
	});
});

describe("an answer's copy owed to the main leader, kept on its escalation", () => {
	it("keeps a closed escalation whose copy is owed past CLOSED_KEPT, reads it back after a restart, and lets it go once delivered", () => {
		const store = TaskStore.inMemory();
		const raise = (n: number) =>
			store.raiseByDevhub(
				{
					condition: {
						subject: "devhub",
						kind: "devhub_bug",
						marks: `x${String(n)}`,
					},
					title: `不具合 ${String(n)}`,
					markdown: "失敗した",
				},
				n,
			).escalation;
		const owed = raise(1);
		store.withdraw(owed.id, "済んだ", 1_001);
		const copy = {
			who: "答えは別のリーダーの番が受けて動きます (中継は要りません)。",
			words: [{ text: "今夜で", option: "今夜", pictures: ["a.png"] }],
		};
		store.setLeaderCopy(owed.id, copy);
		for (let n = 2; n <= CLOSED_KEPT + 3; n += 1)
			store.withdraw(raise(n).id, "済んだ", 1_000 + n);
		expect(store.escalation(owed.id)?.leaderCopy).toEqual(copy);
		const restarted = TaskStore.inMemory(
			tasksFromJson(JSON.parse(JSON.stringify(store.file))),
		);
		expect(restarted.escalation(owed.id)?.leaderCopy).toEqual(copy);
		restarted.setLeaderTold(owed.id, 2_000);
		expect(restarted.escalation(owed.id)).toBeUndefined();
		// The archive keeps that the main leader has it: no copy again.
		const record = restarted.closed("escalation", owed.id);
		expect(
			record?.kind === "escalation" ? record.record : undefined,
		).toMatchObject({ leaderTold: 2_000 });
	});

	it("records once that the main leader has an answer: the owed copy goes with it, the first time stands", () => {
		const store = TaskStore.inMemory();
		const { escalation } = store.raiseByDevhub(
			{
				condition: { subject: "devhub", kind: "devhub_bug", marks: "x" },
				title: "不具合",
				markdown: "失敗した",
			},
			1,
		);
		store.setLeaderCopy(escalation.id, {
			who: "答えは別のリーダーの番が受けて動きます (中継は要りません)。",
			words: [{ text: "今夜で" }],
		});
		store.setLeaderTold(escalation.id, 10);
		expect(store.escalation(escalation.id)?.leaderCopy).toBeUndefined();
		expect(store.escalation(escalation.id)?.leaderTold).toBe(10);
		store.setLeaderTold(escalation.id, 20);
		expect(store.escalation(escalation.id)?.leaderTold).toBe(10);
		const restarted = TaskStore.inMemory(
			tasksFromJson(JSON.parse(JSON.stringify(store.file))),
		);
		expect(restarted.escalation(escalation.id)?.leaderTold).toBe(10);
	});
});

describe("an empty gate, deleted the moment it holds nothing", () => {
	const wait = (store: TaskStore, before: readonly string[], what = "Bob") =>
		store.createGate(
			{
				conditions: [{ kind: "external", what }],
				by: { kind: "party", name: "human: Bob" },
				before: before as `t${number}`[],
			},
			2,
		);

	it("goes when the task it held is done, its record on the file", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = wait(store, [`t${String(task.id)}`]);
		store.complete(task.id, undefined, 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.edges).toEqual([]);
		expect(store.task(task.id)).toBeUndefined();
		expect(store.file.emptiedGates).toEqual([
			{ gate: gate.id, words: "「Bob」", at: 3 },
		]);
		expect(() => store.requireGate(gate.id)).toThrow(
			/gate=1 「「Bob」」 は空になったので消しました。何も止めていませんでした/u,
		);
	});

	it("stays while it holds one open task, and goes with the last", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		wait(store, [`t${String(a.id)}`, `t${String(b.id)}`]);
		store.complete(a.id, undefined, 3);
		expect(store.gates()).toHaveLength(1);
		store.complete(b.id, undefined, 4);
		expect(store.gates()).toEqual([]);
	});

	it("goes when its edge out is removed, recorded on the file", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = wait(store, [`t${String(task.id)}`]);
		store.removeEdges([{ from: gateRef(gate.id), to: taskRef(task.id) }], 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.emptiedGates).toEqual([
			{ gate: gate.id, words: "「Bob」", at: 3 },
		]);
	});

	it("goes in turn when the only gate after it goes", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const second = wait(store, [`t${String(task.id)}`], "後");
		const first = store.createGate(
			{
				conditions: [{ kind: "external", what: "前" }],
				by: { kind: "party", name: "human: Bob" },
				before: [gateRef(second.id)],
			},
			2,
		);
		expect(store.gates()).toHaveLength(2);
		store.complete(task.id, undefined, 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.emptiedGates?.map((one) => one.gate).sort()).toEqual(
			[first.id, second.id].sort(),
		);
	});

	it("is deleted on load when the file kept one", () => {
		const dir = folder({
			[TASKS_FILE]: {
				version: 2,
				nextTask: 2,
				nextEscalation: 1,
				nextGate: 2,
				tasks: [
					{
						id: 1,
						title: "A",
						createdAt: 1,
						updatedAt: 5,
						done: { at: 5 },
						agents: [],
						links: [],
					},
				],
				escalations: [],
				gates: [
					{
						id: 1,
						conditions: [{ kind: "external", what: "Bob" }],
						by: { kind: "party", name: "human: Bob" },
						createdAt: 2,
					},
				],
				edges: [{ from: "g1", to: "t1" }],
			},
		});
		const { store, refused } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		expect(store.gates()).toEqual([]);
		expect(store.task(1)).toBeUndefined();
		expect(store.file.emptiedGates).toMatchObject([{ gate: 1, at: 5 }]);
	});
});

// statiolake/project-items#340: a gate's conditions are edited whole
// (`task gate edit G --until …`), and what is counted from its arming is
// counted from the edit.
describe("a gate's conditions, edited", () => {
	const ITEM = "https://github.com/acme/app/issues/7";
	const OTHER = "https://github.com/acme/app/issues/8";

	it("replaces them whole and counts from the edit: the expectation, the last check, a new item's reading", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = store.createGate(
			{
				conditions: [
					{ kind: "external", what: "Bob" },
					{ kind: "changed", item: ITEM },
				],
				by: { kind: "party", name: "upstream maintainer" },
				before: [taskRef(task.id)],
				expectMs: 3_600_000,
			},
			10,
		);
		const since = { at: 20, updatedAt: "2026-12-01T00:00:00Z" } as never;
		store.setChangedSince(gate.id, ITEM, since);
		store.gateChecked(gate.id, "Slack: まだ", 30);
		expect(planOf(store.file).expectAt(gate.id)).toBe(10 + 3_600_000);
		const edited = store.editGate(
			gate.id,
			{
				until: [
					{ kind: "changed", item: ITEM },
					{ kind: "changed", item: OTHER },
				],
			},
			1_000,
		);
		expect(edited.conditions).toEqual([
			// The same item keeps what it is compared against.
			{ kind: "changed", item: ITEM, since },
			{ kind: "changed", item: OTHER },
		]);
		expect(edited.checked).toBeUndefined();
		expect(edited.by).toEqual({ kind: "party", name: "upstream maintainer" });
		// Armed again at the edit: --expect 1h counts from it.
		expect(planOf(store.file).armedAt(gate.id)).toBe(1_000);
		expect(planOf(store.file).expectAt(gate.id)).toBe(1_000 + 3_600_000);
		// Kept across a restart.
		const restarted = TaskStore.inMemory(
			tasksFromJson(JSON.parse(JSON.stringify(store.file))),
		);
		expect(planOf(restarted.file).armedAt(gate.id)).toBe(1_000);
	});

	it("refuses a clock's gate given more than times without --by, and too many or none", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = store.createGate(
			{
				conditions: [{ kind: "time", at: 5_000 }],
				by: undefined,
				before: [taskRef(task.id)],
			},
			2,
		);
		expect(gate.by).toEqual({ kind: "clock" });
		expect(() =>
			store.editGate(
				gate.id,
				{ until: [{ kind: "external", what: "Bob" }] },
				3,
			),
		).toThrow(/--by clock は時刻だけのゲート用です.*--by/u);
		const moved = store.editGate(
			gate.id,
			{
				until: [{ kind: "external", what: "Bob" }],
				by: { kind: "party", name: "Bob" },
			},
			3,
		);
		expect(moved.by).toEqual({ kind: "party", name: "Bob" });
		expect(() => store.editGate(gate.id, { until: [] }, 4)).toThrow(
			/--until <条件>/u,
		);
		expect(() =>
			store.editGate(
				gate.id,
				{
					until: Array.from({ length: 9 }, (_, n) => ({
						kind: "external" as const,
						what: String(n),
					})),
				},
				4,
			),
		).toThrow(/8 個まで/u);
	});
});

describe("one open task per item", () => {
	const ISSUE = "https://github.com/acme/app/issues/94";

	it("refuses a second task for an Issue an open task has, whatever the URL's tail, and says which", () => {
		const { store } = TaskStore.load(folder());
		const first = store.createTask({ title: "A", issue: ISSUE }, 1);
		for (const link of [ISSUE, `${ISSUE}#issuecomment-1`, ISSUE.toUpperCase()])
			expect(() => store.createTask({ title: "B", issue: link }, 2)).toThrow(
				new RegExp(`はもう %${String(first.id)} 「A」 のものです`, "u"),
			);
		expect(store.tasks()).toHaveLength(1);
		// Another Issue, or no Issue, is no duplicate.
		store.createTask(
			{ title: "C", issue: "https://github.com/acme/app/issues/95" },
			3,
		);
		store.createTask({ title: "D" }, 4);
		expect(store.tasks()).toHaveLength(3);
	});

	it("allows a new task for an Issue once the open task is done", () => {
		const { store } = TaskStore.load(folder());
		const first = store.createTask({ title: "A", issue: ISSUE }, 1);
		store.complete(first.id, "済み", 2);
		expect(() =>
			store.createTask({ title: "B", issue: ISSUE }, 3),
		).not.toThrow();
	});
});

describe("the graph edited as one change", () => {
	it("removes and adds in one commit, telling the listeners once", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		const c = store.createTask({ title: "C" }, 1);
		store.addEdges([{ from: taskRef(a.id), to: taskRef(c.id) }], 2);
		let told = 0;
		const seen: string[][] = [];
		store.onChange(() => {
			told += 1;
			seen.push(store.file.edges.map((one) => `${one.from}>${one.to}`));
		});
		store.editEdges(
			{
				remove: [{ from: taskRef(a.id), to: taskRef(c.id) }],
				add: [{ from: taskRef(b.id), to: taskRef(c.id) }],
			},
			3,
		);
		// Never a moment with %3 after nothing.
		expect(told).toBe(1);
		expect(seen).toEqual([["t2>t3"]]);
	});

	it("is refused whole on a cycle in the result, changing nothing", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		store.addEdges([{ from: taskRef(a.id), to: taskRef(b.id) }], 2);
		const before = store.file;
		expect(() =>
			store.editEdges(
				{
					remove: [],
					add: [{ from: taskRef(b.id), to: taskRef(a.id) }],
				},
				3,
			),
		).toThrow(/循環になります/u);
		expect(store.file).toBe(before);
		// The same edge is fine once the one it would cycle with goes.
		store.editEdges(
			{
				remove: [{ from: taskRef(a.id), to: taskRef(b.id) }],
				add: [{ from: taskRef(b.id), to: taskRef(a.id) }],
			},
			4,
		);
		expect(store.file.edges).toEqual([{ from: "t2", to: "t1" }]);
	});

	it("refuses a task not there", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		expect(() =>
			store.editEdges(
				{ remove: [], add: [{ from: "t9", to: taskRef(a.id) }] },
				2,
			),
		).toThrow();
		expect(store.file.edges).toEqual([]);
	});
});

describe("a transaction", () => {
	it("tells the listeners once, at the end, with every change in", () => {
		const store = TaskStore.inMemory();
		let told = 0;
		store.onChange(() => {
			told += 1;
		});
		store.transaction(() => {
			const a = store.createTask({ title: "A" }, 1);
			const b = store.createTask({ title: "B" }, 1);
			store.addEdges([{ from: taskRef(a.id), to: taskRef(b.id) }], 1);
			expect(told).toBe(0);
		});
		expect(told).toBe(1);
		expect(store.tasks()).toHaveLength(2);
	});

	it("puts the file back on a throw, and tells nothing", () => {
		const store = TaskStore.inMemory();
		const before = store.file;
		let told = 0;
		store.onChange(() => {
			told += 1;
		});
		expect(() =>
			store.transaction(() => {
				store.createTask({ title: "A" }, 1);
				throw new Error("no");
			}),
		).toThrow("no");
		expect(store.file).toBe(before);
		expect(told).toBe(0);
	});
});

/** A tasks file on disk with task 1 keeping `old` links the old way. */
function oldFile(dir: string, old: Record<string, unknown>): void {
	const { store } = TaskStore.load(dir);
	store.createTask({ title: "A" }, 1);
	store.flush();
	const path = join(dir, TASKS_FILE);
	const raw = JSON.parse(readFileSync(path, "utf8")) as {
		version: number;
		tasks: Record<string, unknown>[];
	};
	const { pulls: _pulls, ...task } = raw.tasks[0]!;
	raw.tasks[0] = { ...task, ...old };
	// Links kept the old way are a file of version 5 at the latest.
	raw.version = 5;
	writeFileSync(path, JSON.stringify(raw));
}

describe("one controlling Issue per task, once (version 5 to 6)", () => {
	const I1 = "https://github.com/acme/app/issues/1";
	const I2 = "https://github.com/acme/app/issues/2";
	const P1 = "https://github.com/acme/app/pull/10";

	it("splits a stored task with two Issues once, says so, and keeps the list for the main leader", () => {
		const dir = folder();
		oldFile(dir, { links: [I1, I2] });
		const loaded = TaskStore.load(dir, undefined, 5);
		expect(loaded.migrated?.join(" ")).toMatch(
			/a task has one controlling Issue and its pull requests now: 1 task\(s\) converted \(%1 split into %1, %2\)/u,
		);
		expect(loaded.store.tasks().map((one) => [one.issue, one.pulls])).toEqual([
			[I1, []],
			[I2, []],
		]);
		expect(loaded.store.task(2)?.title).toBe("A (acme/app#2)");
		// On disk, and never again.
		const again = TaskStore.load(dir, undefined, 6);
		expect(again.migrated).toBeUndefined();
		expect(again.store.tasks()).toHaveLength(2);
		expect(
			(again.store.file.standings ?? [])
				.filter((one) => one.kind === "links_changed")
				.map((one) => one.text),
		).toEqual([
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2 (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)",
		]);
	});

	it("drops other links and labels, and keeps the pull requests under the task's Issue across a restart", () => {
		const dir = folder();
		oldFile(dir, {
			links: [I1, P1, "https://example.com/spec", "devhub:task/3"],
			linkLabels: { [P1]: "fix" },
			relations: { under: [], notUnder: [{ pr: P1, issue: I1 }] },
		});
		const loaded = TaskStore.load(dir, undefined, 5);
		expect(loaded.store.task(1)).toMatchObject({ issue: I1, pulls: [P1] });
		expect(loaded.store.task(1)).not.toHaveProperty("links");
		expect(loaded.store.task(1)).not.toHaveProperty("linkLabels");
		expect(loaded.store.task(1)).not.toHaveProperty("relations");
		const again = TaskStore.load(dir, undefined, 6);
		// Settled against GitHub by the pull-request sync, as any task's:
		// nothing waits apart, and nothing is converted again.
		expect(again.migrated).toBeUndefined();
		expect(again.store.task(1)).toMatchObject({ issue: I1, pulls: [P1] });
		expect(again.store.file).not.toHaveProperty("linkChecks");
		expect(
			(again.store.file.standings ?? [])
				.filter((one) => one.kind === "links_changed")
				.map((one) => one.text),
		).toEqual([
			"- %1「A」: GitHub の Issue・PR でないリンクを外した: https://example.com/spec devhub:task/3",
			"- %1「A」: リンクのラベルを外した (1 件)",
		]);
	});

	it("starts a PR-only task with no pull request, a line of the log for it", () => {
		const dir = folder();
		oldFile(dir, { links: [P1] });
		const { store, migrated } = TaskStore.load(dir, undefined, 5);
		expect(store.task(1)).toMatchObject({ pulls: [] });
		expect(store.task(1)?.issue).toBeUndefined();
		expect(store.file).not.toHaveProperty("linkChecks");
		expect(migrated?.join(" ")).toContain(
			`%1's pull request ${P1} was dropped: the task has no Issue, and which Issue the pull request closes cannot be read without GitHub; the task starts with no pull requests.`,
		);
	});
});

describe("what only a conversion wrote, in a file of this version", () => {
	const I1 = "https://github.com/acme/app/issues/1";
	const P1 = "https://github.com/acme/app/pull/10";
	const P2 = "https://github.com/acme/app/pull/20";

	/** A file of this version with two tasks, patched by `patch`. */
	function current(dir: string, patch: (raw: Record<string, unknown>) => void) {
		const { store } = TaskStore.load(dir);
		store.createTask({ title: "A", issue: I1 }, 1);
		store.createTask({ title: "B" }, 1);
		store.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<
			string,
			unknown
		>;
		patch(raw);
		writeFileSync(path, JSON.stringify(raw));
	}

	it("drops stored link checks, each said: a task with an Issue keeps its pull requests, one without starts with none", () => {
		const dir = folder();
		current(dir, (raw) => {
			const tasks = raw["tasks"] as Record<string, unknown>[];
			tasks[0] = { ...tasks[0], pulls: [P1] };
			raw["linkChecks"] = [
				{ task: 1, pulls: [P1] },
				{ task: 2, pulls: [P2] },
			];
		});
		const loaded = TaskStore.load(dir, undefined, 5);
		expect(loaded.refused).toBeUndefined();
		expect(loaded.migrated).toEqual([
			"%1's link check was dropped: its pull requests stay under its Issue and are settled against GitHub by the pull-request sync.",
			`%2's pull request ${P2}, waiting on a link check, was dropped: the task has no Issue, and which Issue the pull request closes is no longer read from GitHub for a conversion; the task starts with no pull requests.`,
		]);
		expect(loaded.store.task(1)).toMatchObject({ issue: I1, pulls: [P1] });
		expect(loaded.store.task(2)).toMatchObject({ pulls: [] });
		// The main leader, told the result would follow, is told it.
		expect(
			(loaded.store.file.standings ?? [])
				.filter((one) => one.kind === "links_changed")
				.map((one) => one.text),
		).toEqual([
			"- %2「B」: PR acme/app#20 を外した: PR が閉じる Issue は変換のために GitHub から読まなくなった。このタスクは Issue なし",
		]);
		// Written: never again.
		const again = TaskStore.load(dir, undefined, 6);
		expect(again.migrated).toBeUndefined();
		expect(
			JSON.parse(readFileSync(join(dir, TASKS_FILE), "utf8")),
		).not.toHaveProperty("linkChecks");
	});

	it("says a gate made from a wait in its note, and drops the mark", () => {
		const dir = folder();
		current(dir, (raw) => {
			raw["gates"] = [
				{
					id: 1,
					conditions: [{ kind: "external", what: "Bob から" }],
					by: { kind: "party", name: "unknown" },
					note: "Bob から",
					createdAt: 1,
					migrated: true,
				},
				{
					id: 2,
					conditions: [{ kind: "time", at: 99 }],
					by: { kind: "clock" },
					createdAt: 1,
					migrated: true,
				},
			];
			raw["nextGate"] = 3;
			raw["edges"] = [
				{ from: "g1", to: "t2" },
				{ from: "g2", to: "t2" },
			];
		});
		const loaded = TaskStore.load(dir, undefined, 5);
		expect(loaded.migrated).toEqual([
			'gate=1\'s mark "made from a wait" was dropped: its note says the satisfier was a guess now.',
			'gate=2\'s mark "made from a wait" was dropped: its satisfier (not a party) was not a guess.',
		]);
		expect(loaded.store.gate(1)?.note).toBe(
			`Bob から ${GUESSED_SATISFIER_NOTE}`,
		);
		expect(loaded.store.gate(2)?.note).toBeUndefined();
		expect(loaded.store.gate(1)).not.toHaveProperty("migrated");
		expect(TaskStore.load(dir, undefined, 6).migrated).toBeUndefined();
	});
});

describe("the archive: what leaves the tasks file is kept apart, read only (statiolake/project-items#207)", () => {
	/** A store on disk that counts each read of the archive. */
	const onDisk = (dir: string) => {
		const reads: string[] = [];
		const order: string[] = [];
		const io: TaskStoreIo = {
			exists: existsSync,
			read: (path) => {
				reads.push(path);
				return readFileSync(path, "utf8");
			},
			write: (path, text) => {
				order.push(path);
				writeFileSync(path, text);
			},
			append: (path, text) => {
				order.push(path);
				appendFileSync(path, text);
			},
			moveAside: () => undefined,
		};
		return { ...TaskStore.load(dir, io), reads, order };
	};

	it("appends a task done or dropped, before the tasks file is written; the tasks file never holds it again, and nothing reads the archive until it is asked for", () => {
		const dir = folder();
		const { store, reads, order } = onDisk(dir);
		const done = store.createTask({ title: "移行" }, 1);
		const dropped = store.createTask({ title: "やめた" }, 2);
		store.setLoopFields(done.id, () => ({
			cleanupHold: {
				what: "完了",
				why: "マスターの「完了」",
				leftovers: [],
				at: 50,
			},
		}));
		order.length = 0;
		store.complete(done.id, undefined, 100);
		store.drop([dropped.id], 200);
		const archive = join(dir, ARCHIVE_FILE);
		expect(order[0]).toBe(archive);
		expect(order).toContain(join(dir, TASKS_FILE));
		const read = readArchive(readFileSync(archive, "utf8"));
		expect(read.unread).toBe(0);
		expect([...read.records.values()]).toMatchObject([
			{
				kind: "task",
				id: done.id,
				title: "移行",
				how: "完了",
				at: 100,
				why: "マスターの「完了」",
			},
			{ kind: "task", id: dropped.id, title: "やめた", how: "外す" },
		]);
		expect(store.tasks()).toEqual([]);
		// Writing it and every change since never read it.
		expect(reads.filter((one) => one === archive)).toEqual([]);
		// A lookup does, once, and finds it; a restart's store too.
		expect(store.closed("task", done.id)).toMatchObject({
			title: "移行",
			how: "完了",
		});
		expect(store.closed("task", dropped.id)).toMatchObject({ how: "外す" });
		expect(reads.filter((one) => one === archive)).toHaveLength(1);
		const again = TaskStore.load(dir).store;
		expect(again.closed("task", done.id)).toMatchObject({ title: "移行" });
		// A number is never given again.
		expect(again.createTask({ title: "次" }, 300).id).toBe(dropped.id + 1);
	});

	it("refuses a write that names a closed task with what it was: read only, nothing changed, where its record is", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "移行" }, 1);
		store.complete(task.id, "済んだ", 100);
		expect(() => store.edit(task.id, { title: "x" }, 200)).toThrow(
			`%${String(task.id)} 「移行」: ${new Date(100).toISOString()} に 完了 で閉じました (済んだ)。閉じたものは読むだけで、何も変えていません (記録: 'task show ${String(task.id)}')。続きの作業は新しいタスクにしてください: 'task new'。`,
		);
		// One that never was is still none.
		expect(() => store.requireTask(task.id + 1)).toThrow(/%2 はありません/u);
	});

	it("keeps a handled trouble let go past the kept ones, and a write naming it is refused with what it was", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const ids: number[] = [];
		for (let n = 0; n <= HANDLED_TROUBLES_KEPT; n += 1) {
			const one = store.raiseTrouble(
				{
					taskId: task.id,
					blocking: true,
					origin: "devhub",
					title: `壊れた ${String(n)}`,
					markdown: "x",
				},
				10 + n,
			);
			store.setTrouble(one.id, (was) => ({
				...was,
				handled: { at: 100 + n, how: "close" },
			}));
			ids.push(one.id);
		}
		expect(store.trouble(ids[0]!)).toBeUndefined();
		expect(store.closed("trouble", ids[0]!)).toMatchObject({
			title: "壊れた 0",
			handled: "close",
			at: 100,
		});
		expect(() => store.requireTrouble(ids[0]!)).toThrow(
			/trouble 1 「壊れた 0」 \(%1\): .* に close で閉じました/u,
		);
		expect(() => store.requireTrouble(999)).toThrow(
			"trouble 999 はありません。",
		);
	});

	it("puts nothing in the archive for a transaction that threw: what left came back", () => {
		const archive: string[] = [];
		const store = TaskStore.inMemory(undefined, archive);
		const task = store.createTask({ title: "A" }, 1);
		expect(() =>
			store.transaction(() => {
				store.complete(task.id, undefined, 10);
				throw new Error("no");
			}),
		).toThrow("no");
		expect(store.task(task.id)).toBeDefined();
		expect(store.closed("task", task.id)).toBeUndefined();
		expect(archive).toEqual([]);
		store.complete(task.id, undefined, 20);
		expect(readArchive(archive.join("")).records.size).toBe(1);
	});

	it("names a closed bug report of the archive a trouble once, with the tasks file's conversion from version 10", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		store.createTask({ title: "A" }, 1);
		const raw = JSON.parse(JSON.stringify(store.file)) as Record<
			string,
			unknown
		>;
		writeFileSync(
			join(dir, TASKS_FILE),
			JSON.stringify({ ...raw, version: 10 }),
		);
		const bug = {
			kind: "bug",
			id: 4,
			taskId: 1,
			title: "CI が長い",
			at: 3,
			handled: "close",
			record: {},
		};
		writeFileSync(join(dir, ARCHIVE_FILE), `${JSON.stringify(bug)}\n`);
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toContain("converted to version 11");
		expect(
			JSON.parse(readFileSync(join(dir, ARCHIVE_FILE), "utf8").trim()),
		).toEqual({ ...bug, kind: "trouble" });
		expect(loaded.store.closed("trouble", 4)).toMatchObject({
			title: "CI が長い",
		});
	});

	it("counts the lines that do not read, and says so where a lookup finds nothing", () => {
		const dir = folder({ [ARCHIVE_FILE]: "not json\n" });
		const { store } = TaskStore.load(dir);
		const task = store.createTask({ title: "A" }, 1);
		// Gone from the tasks file with no record (as before there was an archive).
		const raw = JSON.parse(JSON.stringify(store.file)) as { tasks: unknown[] };
		raw.tasks = [];
		writeFileSync(join(dir, TASKS_FILE), JSON.stringify(raw));
		const again = TaskStore.load(dir).store;
		expect(again.closed("task", task.id)).toBeUndefined();
		expect(() => again.requireTask(task.id)).toThrow(
			/は終わっていて \(完了か破棄\)、アーカイブにありません \(アーカイブの 1 行が読めません\)/u,
		);
	});
});
