import { requestId } from "../../model/conversation.js";
import { conditionOn } from "../../model/condition.js";
import { DEVHUB_SUBJECT, taskSubject } from "../../model/subject.js";
import {
	taskId,
	escalationId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { EMPTY_TASKS } from "../../model/tasksFile.js";
import { TASK_CLOSED_NOTE } from "../../model/escalations.js";
import { folder } from "./taskStore.testKit.js";
import { wrong } from "../../model/fake.testKit.js";

describe('every escalation is on a task (docs/orchestrator.md, "Tracking tasks")', () => {
	const asked = (marks: string, taskId?: TaskId) => ({
		...(taskId === undefined ? {} : { taskId }),
		condition: conditionOn(
			DEVHUB_SUBJECT,
			"question_untasked",
			requestId(marks),
		),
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
		store.close(done.id, { what: "完了" }, 3);
		store.close(dropped.id, { what: "外す" }, 4);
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
			id: taskId(1),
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
				nextTask: taskId(2),
				nextEscalation: escalationId(2),
				tasks: [task],
				escalations: [wrong(one)],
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
		// Version 9: DevHub's bug (!2) is a trouble, separate on its
		// tracking task.
		expect(now.escalation(escalationId(2))).toBeUndefined();
		const [tracked] = now.troubles();
		expect(tracked).toMatchObject({
			blocking: false,
			origin: "devhub",
			title: "DevHub の不具合: 壊れた",
		});
		expect(now.requireTask(tracked!.taskId as TaskId)).toMatchObject({
			tracking: true,
			title: "DevHub の不具合: 壊れた を追跡",
		});
		expect(now.escalation(escalationId(3))).toBeUndefined();
		expect(now.escalation(escalationId(4))?.withdrawn).toEqual({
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
		expect(now.rows()).toEqual([
			{
				subject: taskSubject(open.id),
				kind: "ci_failing",
				marks: { card: "pr1", head: "abc" },
				text: "CI が落ちている",
				at: 3,
				rungs: [{ to: "member", at: 3, text: "CI が落ちている" }],
			},
		]);
		expect(now.escalation(escalationId(1))?.kind).toBe("question");
		expect(now.escalation(escalationId(2))).toBeUndefined();
		expect(now.escalation(escalationId(3))).toBeUndefined();
		expect(now.troubles()).toEqual([
			expect.objectContaining({
				id: 1,
				taskId: open.id,
				blocking: true,
				origin: "leader",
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
			`!2 「DevHub が CI を読み違えた」, an open DevHub bug, is bug 1 now (leader, blocking %${String(open.id)}).`,
		);
		expect(said).toContain(
			"!3 「カードを読めない」 (github_unread) was dropped",
		);
		expect(said).toContain(`%${String(open.id)}'s nag was dropped`);
		expect(existsSync(`${path}.v8.migrated`)).toBe(true);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});
});
