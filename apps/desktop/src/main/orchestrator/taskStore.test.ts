import type { Escalation } from "../../model/escalations.js";
import { storedFile } from "../../model/tasksStorage/stored.testKit.js";
import {
	aNode,
	aNumberedAgentId,
	aTaskNumber,
	aTroubleId,
	aTroubleNumber,
	anEscalationNumber,
} from "../../model/ids.testKit.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import { bindAgent, succeedAgent } from "../../model/taskAgents.js";
import { made } from "../../model/tasks.testKit.js";
import type { Trouble } from "../../model/troubles.js";
import { linkId } from "../../model/github.js";
import { taskCondition, conditionOn } from "../../model/condition.js";
import type { Row } from "../../model/row.js";
import { requestId } from "../../model/conversation.js";
import { DEVHUB_SUBJECT, taskSubject } from "../../model/subject.js";
import { itemAt } from "../../model/github.testKit.js";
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
import { writeFileAtomic } from "../../model/atomicFile.js";
import { keepAside } from "../storage/jsonFile.js";
import { TaskStore } from "./taskStore.js";
import { EMPTY_TASKS, TASKS_FILE } from "../../model/tasksFile.js";
import { tasksJson } from "../../model/tasksStorage/current/file.js";
import type { TaskStoreIo } from "./tasksOnDisk.js";
import { taskRef, type PlanEdge } from "../../model/plan.js";
import { CLOSED_ESCALATIONS_KEPT } from "../../model/escalationRules.js";
import { folder, reloaded, idsIn, nodeIn } from "./taskStore.testKit.js";

describe("the task store on disk", () => {
	it("reads what names an agent by an id it had as naming the agent it is now", () => {
		const dir = folder();
		const [WAS, NOW] = [aNumberedAgentId(1), aNumberedAgentId(2)];
		const agent = (agentId: AgentId) => ({ agentId, name: "Sora" });
		const task = succeedAgent(
			bindAgent(made(), agent(WAS), 1),
			WAS,
			agent(NOW),
			2,
		);
		const trouble: Trouble = {
			id: aTroubleId(1),
			number: aTroubleNumber(1),
			taskId: task.id,
			origin: "member",
			blocking: false,
			title: "t",
			markdown: "m",
			at: 1,
			raisedBy: WAS,
		};
		writeFileSync(
			join(dir, TASKS_FILE),
			JSON.stringify(
				tasksJson({
					...EMPTY_TASKS,
					nextNumbers: {
						...EMPTY_TASKS.nextNumbers,
						task: aTaskNumber(9),
						trouble: aTroubleNumber(9),
					},
					tasks: [task],
					troubles: [trouble],
				}),
			),
		);
		expect(TaskStore.load(dir).store.file.troubles[0]?.raisedBy).toBe(NOW);
	});

	it("keeps the copy of an old file beside one kept earlier, never over it, and says which", () => {
		const dir = folder();
		const path = join(dir, TASKS_FILE);
		const old = (nextTask: number) =>
			JSON.stringify({
				version: 10,
				nextTask,
				nextEscalation: 1,
				tasks: [],
				escalations: [],
			});
		const start = (nextTask: number) => {
			writeFileAtomic(path, old(nextTask));
			return TaskStore.load(dir).migrated?.at(-1);
		};
		expect(start(1)).toContain(`is kept as ${path}.v10.migrated.`);
		expect(start(2)).toContain(`is kept as ${path}.v10.migrated.1.`);
		expect(readFileSync(`${path}.v10.migrated`, "utf8")).toBe(old(1));
		expect(readFileSync(`${path}.v10.migrated.1`, "utf8")).toBe(old(2));
	});

	it("deletes a stored lane gate (lane-left:) once (version 5 to 6), and says so", () => {
		// A lane gate is version 5's: version 6 has none.
		const dir = folder({
			[TASKS_FILE]: storedFile(5, {
				nextGate: 2,
				gates: [
					{
						id: 1,
						conditions: [
							{
								kind: "lane-left",
								item: "https://github.com/acme/app/issues/1",
							},
						],
						by: { kind: "party", name: "human" },
						createdAt: 1,
					},
				],
				edges: [{ from: "g1", to: "t1" }],
			}),
		});
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toMatch(
			/gate=1 \(lane-left:\) deleted\./u,
		);
		expect(loaded.store.gates()).toEqual([]);
		expect(loaded.store.file.edges).toEqual([]);
		expect(
			loaded.store.file.rows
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
			id: TaskId,
			kind: "ci_failing" | "no_progress",
			told: number,
		): Row => ({
			...(kind === "ci_failing"
				? taskCondition(kind, id, { card: linkId("c") })
				: taskCondition(kind, id, "m")),
			text: "t",
			at: 1,
			...(told === 0
				? {}
				: { rungs: [{ to: "member" as const, at: 1, text: "t" }] }),
		});
		store.setRows(
			() => false,
			() => [
				row(done.id, "ci_failing", 1),
				row(done.id, "no_progress", 0),
				row(dropped.id, "ci_failing", 0),
				row(open.id, "ci_failing", 1),
			],
		);
		store.close(done.id, { what: "完了" }, 2);
		store.close(dropped.id, { what: "外す" }, 2);
		expect(store.rows()).toEqual([row(open.id, "ci_failing", 1)]);
		store.flush();
		expect(TaskStore.load(dir).store.rows()).toEqual([
			row(open.id, "ci_failing", 1),
		]);
	});

	it("says a stored row of the ledger that does not read, and writes the file without it", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const task = store.createTask({ title: "A" }, 1);
		store.flush();
		const file = JSON.parse(
			readFileSync(join(dir, "orchestrator-tasks.json"), "utf8"),
		) as Record<string, unknown>;
		file["standings"] = [
			{
				subject: `task ${task.id}`,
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
			`a stored row of the ledger does not read and was left out: {"subject":"task ${task.id}","kind":"mystery"`,
		);
		expect(loaded.store.rows()).toEqual([]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("drops what only a conversion wrote from a file of version 11, saying so, with the file as read copied aside", () => {
		const dir = folder();
		const path = join(dir, "orchestrator-tasks.json");
		const before = JSON.stringify(storedFile(11, { linkChecks: [] }));
		writeFileSync(path, before);
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated).toEqual([
			"an empty list of link checks (linkChecks) was dropped: nothing waits on GitHub apart from the pull-request sync.",
			expect.stringContaining("converted to version 13"),
			`the tasks file as it was is kept as ${path}.v11.migrated.`,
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
								marks: `member_question agent=${aNumberedAgentId(1)} request=r`,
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
		expect(migrated?.join(" ")).toContain("version 13");
		expect(migrated?.join(" ")).toContain(
			`a stored row of the ledger does not read and was left out: {"subject":"task ${idsIn(store).task(1)}","text":"鍵がない"`,
		);
		expect(migrated?.join(" ")).toContain(
			`a stored row of the ledger does not read and was left out: {"subject":"task ${idsIn(store).task(1)}","kind":"mystery"`,
		);
		// Version 9: stalled is no_progress, read again (dropped); what was
		// said is its first responder's rung, told; the turn-end workflow
		// check is gone (dropped).
		expect(store.rows()).toEqual([
			{
				subject: taskSubject(idsIn(store).task(1)),
				kind: "question",
				marks: { agentId: aNumberedAgentId(1), request: "r" },
				text: "質問",
				at: 3,
				// Answered by the person (version 6's `answered`): version 7
				// keeps no such mark; the answer went to the leader, and the
				// count starts again.
			},
			{
				subject: taskSubject(idsIn(store).task(1)),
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
		expect(store.taskCalled(aTaskNumber(1))).not.toHaveProperty("notices");
		expect(store.taskCalled(aTaskNumber(1))).not.toHaveProperty("events");
		expect(existsSync(join(dir, `${TASKS_FILE}.v2.migrated`))).toBe(true);
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.rows()).toEqual(store.rows());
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
						prompt: { agentId: aNumberedAgentId(1), requestId: "r1" },
					}),
					trouble(12, {
						kind: "member_question",
						prompt: { agentId: aNumberedAgentId(1), requestId: "q1" },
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
						marks: `member_question agent=${aNumberedAgentId(1)} request=q1`,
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
		expect(migrated?.join(" ")).toContain("converted to version 13");
		// Version 7: one store. The member's report keeps the task, under its
		// number; what DevHub had on the board about the task (a notice
		// turned to the person, a card it could not read, a CLI's permission
		// prompt, a forwarded question) goes on about no task, its
		// condition naming the task, under its number; the cards about no
		// task are an escalation of their own. No usable profile is the
		// fork pool's to say again; the closed one goes. Version 8: each
		// open one about no task is on a tracking task of its own.
		// Version 9: !6 and !8 are troubles on their tracking tasks; !7 is
		// dropped, its tracking task closed on the first pass
		// (`TaskEndings.closeTracking`).
		expect(store.escalations().map((one) => one.number)).toEqual([10, 11, 12]);
		const by = new Map(store.escalations().map((one) => [one.number, one]));
		const tracking = (taskId: TaskId | undefined) => {
			const task = taskId === undefined ? undefined : store.task(taskId);
			return task?.tracking === true ? task.number : undefined;
		};
		expect(store.taskCalled(aTaskNumber(3)).title).toBe(
			"タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
		);
		expect(migrated?.join(" ")).toContain(
			"!7 「タスクがリンクする 1 枚のカードを GitHub から読めていない」 (github_unread) was dropped: an unread card is an in-app notice now",
		);
		expect(by.get(anEscalationNumber(10))).toMatchObject({
			taskId: idsIn(store).task(1),
			origin: "member",
			kind: "question",
		});
		expect(by.get(anEscalationNumber(10))).not.toHaveProperty("condition");
		expect(
			[11, 12].map((id) => [
				tracking(by.get(anEscalationNumber(id))!.taskId),
				by.get(anEscalationNumber(id))?.condition,
			]),
		).toEqual([
			[
				5,
				{
					subject: taskSubject(idsIn(store).task(1)),
					kind: "permission",
					marks: { agentId: aNumberedAgentId(1), request: "r1" },
				},
			],
			[
				6,
				{
					subject: taskSubject(idsIn(store).task(1)),
					kind: "question",
					marks: { agentId: aNumberedAgentId(1), request: "q1" },
				},
			],
		]);
		expect(
			store
				.troubles()
				.map((one) => [
					one.number,
					tracking(one.taskId),
					one.blocking,
					one.origin,
				]),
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
		expect(store.rows()).toEqual([
			{
				subject: taskSubject(idsIn(store).task(1)),
				kind: "question",
				marks: { agentId: aNumberedAgentId(1), request: "q1" },
				text: "W が質問して待っている",
				at: 2,
				rungs: [{ to: "leader", at: 2, text: "W が質問して待っている" }],
			},
		]);
		// The board's count goes on from where it was.
		expect(store.nextNumbers.escalation).toBe(14);
		expect(existsSync(join(dir, `${TASKS_FILE}.v3.migrated`))).toBe(true);
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.rows()).toEqual(store.rows());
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
		expect(migrated?.join(" ")).toContain("converted to version 13");
		expect(store.file).not.toHaveProperty("gateNotices");
		expect(store.file).not.toHaveProperty("linkNotices");
		// Version 9: stalled is no_progress, read again (dropped); a row
		// never said has no rung.
		expect(store.rows()).toEqual([
			{
				subject: { kind: "devhub" },
				kind: "gate_removed",
				marks: "gate=3 を %1 から外した: カードがもうブロックされていない",
				text: "gate=3 を %1 から外した: カードがもうブロックされていない",
				at: 50,
			},
			{
				subject: { kind: "devhub" },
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
		expect(again.store.rows()).toEqual(store.rows());
	});

	it("numbers DevHub's escalations in the one number space, and keeps their numbers", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const first = anEscalationNumber(store.nextNumbers.escalation);
		const raise = (marks: string) =>
			store.raiseByDevhub(
				{
					condition: conditionOn(
						DEVHUB_SUBJECT,
						"question_untasked",
						requestId(marks),
					),
					title: "未読",
					markdown: "カードを読めていない",
				},
				1,
			);
		const unread = raise("cards");
		expect(unread.kind).toBe("raised");
		expect(unread.escalation.number).toBe(first);
		// The same condition stands: nothing new, no number taken.
		expect(raise("cards").kind).toBe("stands");
		expect(store.nextNumbers.escalation).toBe(first + 1);
		expect(raise("other").escalation.number).toBe(first + 1);
		store.flush();
		const again = TaskStore.load(dir).store;
		expect(again.escalationCalled(first).condition).toEqual({
			subject: { kind: "devhub" },
			kind: "question_untasked",
			marks: "cards",
		});
		expect(again.nextNumbers.escalation).toBe(first + 2);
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
		// The burst over.
		store.flush();
		const again = TaskStore.load(dir).store;
		expect(again.tasks().map((one) => one.title)).toEqual(["A"]);
		expect(again.escalations()).toHaveLength(1);
		expect(again.nextNumbers.escalation).toBe(2);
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
			/escalations, work records and requests were converted to 1 tasks \(1 open\) and 1 escalations/u,
		);
		// The memos are not converted, and it is said where they are.
		expect(migrated).toContain(
			`${join(dir, "orchestrator-memos.json")} was not read (nothing reads it now) and was moved aside as ${join(dir, "orchestrator-memos.json.migrated")}.`,
		);
		expect(store.taskCalled(aTaskNumber(1))).toMatchObject({ title: "移行" });
		expect(store.taskCalled(aTaskNumber(1))).not.toHaveProperty("memo");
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
		const aside = `${path}.v2.migrated`;
		const failing = (on: string): TaskStoreIo => ({
			exists: existsSync,
			names: () => [],
			read: (at) => readFileSync(at, "utf8"),
			write: (at, text) => {
				if (broken && at === on) throw full;
				writeFileAtomic(at, text);
			},
			append: (at, text) => {
				appendFileSync(at, text);
			},
			keepAside: (at, as) => {
				if (broken && on === aside) throw full;
				return keepAside(at, as);
			},
			setAside: () => {
				throw new Error("nothing is set aside");
			},
		});
		// The converted file not written, then the copy aside not written.
		for (const on of [path, aside]) {
			broken = true;
			rmSync(aside, { force: true });
			const { store, refused, migrated } = TaskStore.load(dir, failing(on));
			expect(refused?.summary).toContain(
				"に書き込めませんでした（ディスクに空きがありません）",
			);
			expect(refused?.detail).toContain("次の起動で、もう一度書き込みます");
			// What the conversion did is said all the same; the copy aside
			// is said as what precedes the write, not as done.
			expect(migrated?.join(" ")).toContain("version 13");
			expect(migrated?.join(" ")).toContain(
				"before the converted one is written",
			);
			expect(readFileSync(path, "utf8")).toBe(before);
			// The session runs on what was read, a done task's rows gone.
			expect(store.rows()).toEqual([
				expect.objectContaining({
					subject: taskSubject(idsIn(store).task(1)),
					kind: "ci_failing",
				}),
			]);
			expect(store.tasks().map((one) => one.number)).toEqual([1]);
			// Nothing changes, nothing is written: quitting leaves the old file.
			store.flush();
			expect(readFileSync(path, "utf8")).toBe(before);
			// The next change is written, the old file copied aside first,
			// whichever write had failed.
			broken = false;
			store.setPinned(idsIn(store).task(1), true);
			store.flush();
			expect(readFileSync(aside, "utf8")).toBe(before);
			expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(13);
			writeFileSync(path, before);
		}
		rmSync(aside, { force: true });
		const next = TaskStore.load(dir);
		expect(next.refused).toBeUndefined();
		expect(next.migrated?.join(" ")).toContain("version 13");
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(13);
		expect(readFileSync(aside, "utf8")).toBe(before);
	});

	it("moves a file that does not read aside, and says so", () => {
		const dir = folder({ [TASKS_FILE]: "{ not json" });
		const { store, refused } = TaskStore.load(dir);
		expect(refused?.summary).toMatch(/を読めませんでした/u);
		expect(store.tasks()).toEqual([]);
		expect(store.lost).toBe(true);
		expect(readFileSync(join(dir, `${TASKS_FILE}.corrupt`), "utf8")).toBe(
			"{ not json",
		);
		// Another one later goes beside it, never over it.
		writeFileSync(join(dir, TASKS_FILE), "{ nor this");
		expect(TaskStore.load(dir).refused?.detail).toContain(
			`${join(dir, `${TASKS_FILE}.corrupt.1`)} に移し`,
		);
		expect(readFileSync(join(dir, `${TASKS_FILE}.corrupt`), "utf8")).toBe(
			"{ not json",
		);
		expect(TaskStore.load(folder({})).store.lost).toBe(false);
	});

	it("tells its listeners after each change", () => {
		const store = TaskStore.inMemory();
		let told = 0;
		store.onChange(() => (told += 1));
		const task = store.createTask({ title: "A" }, 1);
		store.edit(task.id, { title: "B" }, 2);
		store.close(task.id, { what: "完了" }, 3);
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
			/converted to version 13: the plan and the ledger: no stored status, 1 gates and 2 edges/u,
		);
		expect(existsSync(`${path}.v1.migrated`)).toBe(true);
		// Version 9: `stalled` is dropped; what was said is its member's rung.
		expect(store.rows()).toEqual([
			{
				subject: taskSubject(idsIn(store).task(1)),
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
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(13);
		expect(store.file.edges).toEqual([
			{ from: nodeIn(store)("t1"), to: nodeIn(store)("t2") },
			{ from: nodeIn(store)("g1"), to: nodeIn(store)("t2") },
		]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("places a task in the plan when it is made, refusing a cycle whole", () => {
		const store = TaskStore.inMemory();
		store.createTask({ title: "A" }, 1);
		const b = store.createTask(
			{ title: "B", after: [nodeIn(store)("t1")], deadline: 10 * 3_600_000 },
			2,
		);
		expect(store.file.edges).toEqual([
			{ from: nodeIn(store)("t1"), to: nodeIn(store)("t2") },
		]);
		expect(b.deadline).toMatchObject({ setAt: 2, weight0: 4 * 3_600_000 });
		expect(() =>
			store.createTask(
				{
					title: "C",
					after: [nodeIn(store)("t2")],
					before: [nodeIn(store)("t1")],
				},
				3,
			),
		).toThrow(/循環になります/u);
		expect(store.tasks()).toHaveLength(2);
	});

	it("makes a task after one that is done already, which holds it no more", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		store.close(a.id, { what: "完了" }, 2);
		const b = store.createTask({ title: "B", after: [taskRef(a.id)] }, 3);
		expect(store.task(b.id)?.title).toBe("B");
	});
});

describe("the closed escalations kept: the last CLOSED_KEPT", () => {
	it("drops the oldest closed past the limit, never a pending one, and says why when one is asked for", () => {
		const store = TaskStore.inMemory();
		const raise = (n: number) =>
			store.raiseByDevhub(
				{
					condition: {
						subject: DEVHUB_SUBJECT,
						kind: "question_untasked",
						marks: requestId(`x${String(n)}`),
					},
					title: `不具合 ${String(n)}`,
					markdown: "失敗した",
				},
				n,
			).escalation;
		const standing = raise(0);
		const closed: Escalation[] = [];
		for (let n = 1; n <= CLOSED_ESCALATIONS_KEPT + 2; n += 1) {
			const one = raise(n);
			store.withdraw(one.id, "済んだ", 1_000 + n);
			closed.push(one);
		}
		const ids = store.escalations().map((one) => one.id);
		expect(ids).toContain(standing.id);
		expect(ids).not.toContain(closed[0]!.id);
		expect(ids).not.toContain(closed[1]!.id);
		for (const { id } of closed.slice(2)) expect(ids).toContain(id);
		// What left is in the archive: asked for, it is what it was.
		expect(() => store.requireEscalation(closed[0]!.id)).toThrow(
			new RegExp(
				`^!${String(closed[0]!.number)}「不具合 1」 \\(%\\d+\\): .+ に withdrawn で閉じました。閉じたものは読むだけで、何も変えていません`,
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
						subject: DEVHUB_SUBJECT,
						kind: "question_untasked",
						marks: requestId(`x${String(n)}`),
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
		for (let n = 2; n <= CLOSED_ESCALATIONS_KEPT + 3; n += 1)
			store.withdraw(raise(n).id, "済んだ", 1_000 + n);
		expect(store.escalation(owed.id)?.leaderCopy).toEqual(copy);
		const restarted = reloaded(store);
		expect(restarted.escalation(owed.id)?.leaderCopy).toEqual(copy);
		restarted.setLeaderTold(owed.id, 2_000);
		expect(restarted.escalation(owed.id)).toBeUndefined();
		// The archive keeps that the main leader has it: no copy again.
		const record = restarted.closed({ kind: "escalation", id: owed.id });
		expect(
			record?.kind === "escalation" ? record.record : undefined,
		).toMatchObject({ leaderTold: 2_000 });
	});

	it("records once that the main leader has an answer: the owed copy goes with it, the first time stands", () => {
		const store = TaskStore.inMemory();
		const { escalation } = store.raiseByDevhub(
			{
				condition: {
					subject: DEVHUB_SUBJECT,
					kind: "question_untasked",
					marks: requestId("x"),
				},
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
		const restarted = reloaded(store);
		expect(restarted.escalation(escalation.id)?.leaderTold).toBe(10);
	});
});

describe("one open task per item", () => {
	const ISSUE = "https://github.com/acme/app/issues/94";

	it("refuses a second task for an Issue an open task has, whatever the URL's tail, and says which", () => {
		const { store } = TaskStore.load(folder());
		const first = store.createTask({ title: "A", issue: itemAt(ISSUE) }, 1);
		for (const link of [ISSUE, `${ISSUE}#issuecomment-1`, ISSUE.toUpperCase()])
			expect(() =>
				store.createTask({ title: "B", issue: itemAt(link) }, 2),
			).toThrow(
				new RegExp(`はもう %${String(first.number)}「A」 のものです`, "u"),
			);
		expect(store.tasks()).toHaveLength(1);
		// Another Issue, or no Issue, is no duplicate.
		store.createTask(
			{ title: "C", issue: itemAt("https://github.com/acme/app/issues/95") },
			3,
		);
		store.createTask({ title: "D" }, 4);
		expect(store.tasks()).toHaveLength(3);
	});

	it("allows a new task for an Issue once the open task is done", () => {
		const { store } = TaskStore.load(folder());
		const first = store.createTask({ title: "A", issue: itemAt(ISSUE) }, 1);
		store.close(first.id, { what: "完了", note: "済み" }, 2);
		expect(() =>
			store.createTask({ title: "B", issue: itemAt(ISSUE) }, 3),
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
		const seen: (readonly PlanEdge[])[] = [];
		store.onChange(() => {
			told += 1;
			seen.push(store.file.edges);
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
		expect(seen).toEqual([[{ from: taskRef(b.id), to: taskRef(c.id) }]]);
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
		expect(store.file.edges).toEqual([
			{ from: nodeIn(store)("t2"), to: nodeIn(store)("t1") },
		]);
	});

	it("refuses a task not there", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		expect(() =>
			store.editEdges(
				{ remove: [], add: [{ from: aNode("t9"), to: taskRef(a.id) }] },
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

	it("says nothing of a precedence whose change was put back", () => {
		const store = TaskStore.inMemory();
		const { id } = store.createTask({ title: "A" }, 1);
		const asked = store.raise(
			{
				taskId: id,
				title: "q",
				markdown: "b",
				origin: "leader",
				kind: "question",
				recommendation: { text: "r", reversible: true },
			},
			2,
		);
		store.promote(asked.id, 2);
		const blocked = () =>
			store.raiseTrouble(
				{
					taskId: id,
					blocking: true,
					origin: "devhub",
					title: "壊れた",
					markdown: "b",
				},
				3,
			);
		expect(() =>
			store.transaction(() => {
				blocked();
				throw new Error("no");
			}),
		).toThrow("no");
		expect(store.takePrecedenceSaid()).toEqual([]);
		// Kept, it is said.
		blocked();
		expect(store.takePrecedenceSaid()).toHaveLength(1);
	});
});
