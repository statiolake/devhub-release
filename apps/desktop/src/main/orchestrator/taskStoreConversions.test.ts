import { edgeJson } from "../../model/plan.js";
import { itemAt } from "../../model/github.testKit.js";
import { escalationId, taskId, gateId } from "../../model/orchestrationIds.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { tasksFromJson } from "../../model/tasksStorage/current/file.js";
import { GUESSED_SATISFIER_NOTE } from "../../model/tasksStorage/old/versions1to5.js";
import { MARKDOWN_LIMIT } from "../../model/escalationChecks.js";
import { folder } from "./taskStore.testKit.js";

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
		expect(by.get(escalationId(1))).toMatchObject({
			origin: "member",
			taskId: 1,
		});
		expect(by.get(escalationId(1))).not.toHaveProperty("workflowState");
		expect(by.get(escalationId(4))).toMatchObject({
			origin: "devhub",
			kind: "question",
			condition: {
				subject: { kind: "task", id: 1 },
				kind: "permission",
				marks: { agentId: WORKER, request: "r1" },
			},
		});
		expect(store.task(by.get(escalationId(4))!.taskId)).toMatchObject({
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
				origin: "devhub",
				condition: {
					subject: { kind: "task", id: 2 },
					kind: "start_member",
					marks: null,
				},
			}),
		]);
		expect(store.rows()).toEqual([
			{
				subject: { kind: "task", id: 2 },
				kind: "start_member",
				marks: null,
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
		expect(by.get(escalationId(4))?.title).toBe("権限の確認: W が rm を");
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
			[itemAt(I1), []],
			[itemAt(I2), []],
		]);
		expect(loaded.store.task(taskId(2))?.title).toBe("A (acme/app#2)");
		// On disk, and never again.
		const again = TaskStore.load(dir, undefined, 6);
		expect(again.migrated).toBeUndefined();
		expect(again.store.tasks()).toHaveLength(2);
		expect(
			again.store.file.rows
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
		expect(loaded.store.task(taskId(1))).toMatchObject({
			issue: itemAt(I1),
			pulls: [itemAt(P1)],
		});
		expect(loaded.store.task(taskId(1))).not.toHaveProperty("links");
		expect(loaded.store.task(taskId(1))).not.toHaveProperty("linkLabels");
		expect(loaded.store.task(taskId(1))).not.toHaveProperty("relations");
		const again = TaskStore.load(dir, undefined, 6);
		// Settled against GitHub by the pull-request sync, as any task's:
		// nothing waits apart, and nothing is converted again.
		expect(again.migrated).toBeUndefined();
		expect(again.store.task(taskId(1))).toMatchObject({
			issue: itemAt(I1),
			pulls: [itemAt(P1)],
		});
		expect(again.store.file).not.toHaveProperty("linkChecks");
		expect(
			again.store.file.rows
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
		expect(store.task(taskId(1))).toMatchObject({ pulls: [] });
		expect(store.task(taskId(1))?.issue).toBeUndefined();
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
		store.createTask({ title: "A", issue: itemAt(I1) }, 1);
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
		expect(loaded.migrated?.slice(0, -1)).toEqual([
			"%1's link check was dropped: its pull requests stay under its Issue and are settled against GitHub by the pull-request sync.",
			`%2's pull request ${P2}, waiting on a link check, was dropped: the task has no Issue, and which Issue the pull request closes is no longer read from GitHub for a conversion; the task starts with no pull requests.`,
		]);
		expect(loaded.store.task(taskId(1))).toMatchObject({
			issue: itemAt(I1),
			pulls: [itemAt(P1)],
		});
		expect(loaded.store.task(taskId(2))).toMatchObject({ pulls: [] });
		// The main leader, told the result would follow, is told it.
		expect(
			loaded.store.file.rows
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
		expect(loaded.migrated?.slice(0, -1)).toEqual([
			'gate=1\'s mark "made from a wait" was dropped: its note says the satisfier was a guess now.',
			'gate=2\'s mark "made from a wait" was dropped: its satisfier (not a party) was not a guess.',
		]);
		expect(loaded.store.gate(gateId(1))?.note).toBe(
			`Bob から ${GUESSED_SATISFIER_NOTE}`,
		);
		expect(loaded.store.gate(gateId(2))?.note).toBeUndefined();
		expect(loaded.store.gate(gateId(1))).not.toHaveProperty("migrated");
		expect(TaskStore.load(dir, undefined, 6).migrated).toBeUndefined();
	});
});

describe("a file of versions 1 to 5 whose task waits for an Issue and a pull request", () => {
	const ISSUE = "https://github.com/acme/web/issues/9";
	const PULL = "https://github.com/acme/web/pull/4";
	const TASK = {
		id: 1,
		title: "リリース",
		links: [],
		agents: [],
		createdAt: 1,
		updatedAt: 1,
	};
	const conditions = [
		{ kind: "changed", item: ISSUE },
		{ kind: "changed", item: PULL },
	];
	const file = (version: number) => ({
		version,
		nextTask: 2,
		nextEscalation: 1,
		escalations: [],
		...(version === 1
			? { tasks: [{ ...TASK, status: "waiting", until: conditions }] }
			: {
					tasks: [{ ...TASK, rev: 1 }],
					gates: [{ id: 1, conditions, by: { kind: "clock" }, createdAt: 1 }],
					nextGate: 2,
					edges: [{ from: "g1", to: "t1" }],
				}),
	});

	it.each([1, 2, 3, 4, 5])(
		"version %i: is read whole, kept as it was beside, and still waits for both once written",
		(version) => {
			const dir = folder();
			const path = join(dir, TASKS_FILE);
			const text = JSON.stringify(file(version));
			writeFileSync(path, text);
			TaskStore.load(dir, undefined, 5);
			expect(existsSync(`${path}.corrupt`)).toBe(false);
			expect(readFileSync(`${path}.v${String(version)}.migrated`, "utf8")).toBe(
				text,
			);

			const again = TaskStore.load(dir, undefined, 6);
			expect(again.migrated).toBeUndefined();
			expect(again.store.file.gates.map((one) => one.conditions)).toEqual([
				[
					{ kind: "changed", item: itemAt(ISSUE) },
					{ kind: "changed", item: itemAt(PULL) },
				],
			]);
			expect(again.store.file.edges.map(edgeJson)).toEqual([
				{ from: "g1", to: "t1" },
			]);
		},
	);
});
