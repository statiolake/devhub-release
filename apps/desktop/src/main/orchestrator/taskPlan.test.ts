import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { requestId, type RequestId } from "../../model/conversation.js";
import { aRequestChoice } from "../../model/conversation.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { type AgentId, sessionId } from "../../model/ids.js";
import { agentCondition } from "../../model/condition.js";
import {
	taskId,
	gateId,
	type GateId,
	type EscalationId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { describe, expect, it } from "vitest";
import { gateMark } from "../../model/orchestrationIds.js";
import type { PermissionAsk } from "../../model/conversationReadings.js";
import { taskRef } from "../../model/plan.js";
import {
	escalationState,
	isDraft,
	isPending,
	TASK_CLOSED_NOTE,
} from "../../model/escalations.js";
import type { TaskStateKind } from "../../model/taskState.js";
import { YES_REPLY } from "../../model/escalationKinds.js";
import { orderInversions, reviewChanges } from "./planReview.js";
import { RECHECK_NOTE } from "./escalations.js";
import {
	observeAll,
	noticesOf,
	forMemberOf,
	onTracking,
	readBack,
	filed,
	ORCH,
	WORKER,
	OTHER,
	ISSUE_URL,
	closeInStore,
	world,
	issue,
	REC,
	BODY,
	REVIEW_BODY,
	HERE,
	followed,
	raisedNow,
} from "./orchestratorWorld.testKit.js";

describe("a task", () => {
	it("tells the idle member the fact when work stops (no_progress), never what to do", async () => {
		const run = world({ managed: true });
		const task = run.service.tasks.newTask({ title: "ログイン修正" });
		// Made, and no pass yet: 放置 is what a pass finds.
		expect(run.service.board.taskWire(task).state.kind).toBe("neglected");
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		expect(
			tasksIn(run.service.board.wire(), "moving").map((one) => one.id),
		).toEqual([task.id]);
		run.status(WORKER, "idle");
		await nextMoment();
		const told = run.to.filter((one) => one.agent === WORKER);
		expect(told).toEqual([
			{
				agent: WORKER,
				text: expect.stringContaining(
					"%1: 作業が止まっています。任された範囲で次の一手を自分で決めて進めてください。",
				),
			},
		]);
		expect(told[0]!.text).not.toMatch(
			/エスカレーション|task done|してください/u,
		);
	});

	it("is 回答待ち exactly while a question on it is open; answered, it is as the plan says", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, option: "承認する" },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			options: ["承認する", "見送る"],
		});
		await nextMoment();
		expect(filed(run.service, task.id)).toBe("answer");
		expect(
			tasksIn(run.service.board.wire(), "answer").map((t) => t.id),
		).toEqual([task.id]);
		await run.service.answers.give(one.id, "承認する");
		await nextMoment();
		const now = run.store.task(task.id)!;
		expect(filed(run.service, now.id)).toBe("in_progress");
		// Answered, it is closed (kept, answered).
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"answered",
		);
		// A follow-up is a new escalation; an answer again changes nothing.
		await run.service.answers.give(one.id, "もう一度");
		await nextMoment();
		expect(run.service.escalations.byId(one.id)?.answer?.markdown).toBe(
			"承認する",
		);
		// The task's draft: not shown while the answer is on its way to the
		// leader (`#answerInFlight`).
		const two = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "追加",
			markdown: BODY,
		});
		expect(two.id).toBe(one.id + 1);
		// The answer just given is still with a handler (確認中 outranks
		// 回答待ち): the status and the list follow that one state.
		const state = run.service.states.all().get(task.id);
		expect(state?.kind).toBe("checking");
		expect(filed(run.service, task.id)).toBe("in_progress");
		expect(tasksIn(run.service.board.wire(), "answer")).toEqual([]);
		run.service.observe();
		await nextMoment();
		expect(isDraft(run.service.escalations.byId(two.id)!)).toBe(true);
		run.service.escalations.withdraw(two.id, "不要になった", { who: "leader" });
		expect(filed(run.service, task.id)).toBe("in_progress");
	});

	it("the re-check: a member's escalation shown is withdrawn, its member told once to look again, and raised again it stands (no hour)", async () => {
		const run = world({ managed: true });
		const task = run.service.tasks.newTask({
			title: "Slack で X に連絡してよいか",
		});
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		// Raised while it works: the task's draft, shown once it stops.
		const one = run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "X に連絡してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.observe();
		expect(isDraft(run.service.escalations.byId(one.id)!)).toBe(true);
		run.status(WORKER, "idle");
		// Screened on its way up, then released to the board.
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"screening",
		);
		run.service.escalations.screen(one.id, {
			by: anAgentId("leader-1"),
			reason: "他人への連絡",
		});
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
		// The router takes its turns (the screening): no devhub_bug of its own.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		const told = () =>
			run.to.filter(
				(each) =>
					each.agent === WORKER &&
					each.text.includes(
						`マスターが一括で確認し直したので !${String(one.id)}「X に連絡してよいか」を取り下げました`,
					),
			);
		// Its age withdraws nothing.
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
		expect(run.service.escalations.recheck().withdrawn).toEqual([one.id]);
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
		expect(run.service.escalations.byId(one.id)?.withdrawn?.note).toBe(
			RECHECK_NOTE,
		);
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await nextMoment();
		}
		// Exactly one message, however many passes follow.
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toContain(`escalation reraise ${String(one.id)}`);
		expect(filed(run.service, task.id)).not.toBe("answer");
		// Raised again: a new number, a draft shown at the next pass (its
		// member stopped), to the leader's screening; it stands however long.
		const again = run.service.escalations.reraiseEscalation(one.id, WORKER);
		expect(again.id).toBeGreaterThan(one.id);
		expect(isDraft(run.service.escalations.byId(again.id)!)).toBe(true);
		// Shown once the leader's turn on the task (its notices) is over.
		run.routerDone();
		expect(isPending(run.service.escalations.byId(again.id)!)).toBe(true);
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(isPending(run.service.escalations.byId(again.id)!)).toBe(true);
	});

	it("the re-check: a leader's escalation withdrawn is told to the leader, once, by a notice about its task; the plan review goes with it", async () => {
		const run = world({ managed: true });
		const task = run.service.tasks.newTask({ title: "先に Y をマージするか" });
		run.service.tasks.bindTask(task.id, WORKER);
		// Its member stopped (none is shown while it runs).
		run.status(WORKER, "idle");
		const one = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "Y を先にマージしてよいか",
			markdown: BODY,
		});
		expect(run.service.escalations.recheck()).toEqual({
			withdrawn: [one.id],
			reviewed: true,
		});
		await nextMoment();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(60_000);
			run.service.observe();
			await nextMoment();
		}
		const told = run.sent.filter(
			(text) =>
				text.includes(`[task.notice] %${String(task.id)}`) &&
				text.includes("report_withdrawn"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain(
			`マスターが一括で確認し直したので !${String(one.id)}「Y を先にマージしてよいか」を取り下げました`,
		);
		// What raising it anew takes, from the rules `raise` refuses by:
		// the leader's contact on a task
		// with agents.
		expect(told[0]).toContain(
			`!${String(one.id)} を escalation new で新しく上げるなら、`,
		);
		expect(told[0]).toContain(
			`%${String(task.id)} にはエージェントがいるので、リーダーが上げるときも --agent が要ります`,
		);
		// Its member is told nothing: the escalation was the leader's.
		expect(
			run.to.filter(
				(each) =>
					each.agent === WORKER && each.text.includes("一括で再確認したため"),
			),
		).toEqual([]);
		// The plan review went now, whatever its half hour.
		expect(run.sent.some((text) => text.includes("timer.review_plan"))).toBe(
			true,
		);
	});

	it("nothing withdraws an escalation by its age: hours open, off or on, across a restart, it stands until the re-check", async () => {
		const first = world({ managed: true });
		const task = first.service.tasks.newTask({ title: "止まっていた間" });
		first.service.tasks.bindTask(task.id, WORKER);
		const one = first.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		first.later(3 * 60 * 60_000);
		first.service.observe();
		expect(isPending(first.service.escalations.byId(one.id)!)).toBe(true);
		// DevHub restarts 8 hours on, off as every start is.
		const run = world({
			managed: true,
			mode: "off",
			store: readBack(first),
			start: first.clock.now() + 8 * 60 * 60_000,
		});
		run.later(60_000);
		run.service.observe();
		await nextMoment();
		expect(isPending(run.service.escalations.byId(one.id)!)).toBe(true);
		run.service.modes.setMode("full");
		run.later(2 * 60 * 60_000);
		run.service.observe();
		await nextMoment();
		expect(isPending(run.service.escalations.byId(one.id)!)).toBe(true);
		run.service.escalations.recheck();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
	});

	it("the re-check leaves the person's draft: one they are typing an answer to stays", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "下書き" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		await nextMoment();
		run.answering.add(one.id);
		expect(run.service.escalations.recheck().withdrawn).toEqual([]);
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
		run.answering.clear();
		expect(run.service.escalations.recheck().withdrawn).toEqual([one.id]);
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
	});

	it("a blocking trouble stands, and a CLI's prompt is not raised beside it on the same task nor on a tracking task (a trouble is stronger: never both); a prompt's own stands while the prompt holds, the re-check notwithstanding", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		const prompt = (id: AgentId, request: RequestId) => {
			const agent = run.agents.find((each) => each.id === id) as {
				permission?: unknown;
			};
			agent.permission = {
				request,
				what: "rm -rf build",
				choices: [aRequestChoice({ id: "allow", tone: "allow" })],
			} satisfies PermissionAsk;
			run.status(id, "waiting");
		};
		// A failure reported on the task, blocking it.
		const trouble = run.service.troubles.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "後片付けに失敗した",
			markdown: "後片付けに失敗した",
			origin: "leader",
		});
		// Its member on a prompt: not raised while the report stands — not
		// beside it, nor anywhere else.
		prompt(WORKER, requestId("r1"));
		const mine = () =>
			escalationsShown(run.service).filter((each) => each.taskId === task.id);
		expect(mine()).toEqual([]);
		expect(
			escalationsShown(run.service).filter((each) => onTracking(run, each)),
		).toEqual([]);
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(run.service.troubles.trouble(trouble.id)).toMatchObject({
			taskId: task.id,
			blocking: true,
		});
		expect(run.service.troubles.trouble(trouble.id)?.handled).toBeUndefined();
		// A prompt's own (observed), on a task showing nothing else: it
		// stands for the prompt, read every pass, so neither its age nor the
		// re-check takes it.
		const other = run.service.tasks.newTask({ title: "B" });
		run.service.tasks.bindTask(other.id, OTHER);
		prompt(OTHER, requestId("r2"));
		const theirs = () =>
			escalationsShown(run.service).filter((each) => each.taskId === other.id);
		const [first] = theirs();
		expect(first).toMatchObject({
			state: "open",
			kind: "question",
			origin: "devhub",
			subject: `permission agent=${OTHER} request=r2`,
		});
		run.later(3 * 60 * 60_000);
		run.service.observe();
		expect(run.service.escalations.recheck().withdrawn).toEqual([]);
		expect(theirs()).toMatchObject([{ id: first!.id, state: "open" }]);
	});

	it.each(["dropped", "done"] as const)(
		"a task %s: its escalation was held at once under its blocking trouble (back to its draft, never both); closed, the held one goes with the task; the report is kept, moved to a task of its own, which closes once the report is handled",
		async (close) => {
			const run = world({ managed: true });
			run.service.leaderTurns.assign(ORCH);
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, WORKER);
			run.status(WORKER, "idle");
			const one = await run.raiseShown({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title: "X に連絡してよいか",
				markdown: BODY,
				agentId: WORKER,
			});
			const trouble = run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "後片付けに失敗した",
				markdown: "後片付けに失敗した",
				origin: "member",
				raisedBy: WORKER,
			});
			// The report is stronger: the escalation is held at once, back to
			// the task's draft.
			expect(run.service.escalations.byId(one.id)?.draft?.held?.under).toEqual({
				kind: "trouble",
				id: trouble.id,
			});
			expect(run.service.escalations.byId(one.id)?.withdrawn).toBeUndefined();
			// One DevHub raised about the task itself, for nothing it reads.
			const devhubs = raisedNow(
				run.service.troubles.raiseByDevhub({
					taskId: task.id,
					blocking: true,
					origin: "devhub",
					title: "書けなかった",
					markdown: "書けなかった",
				}),
			);
			run.later(61_000);
			// The task closed: its ledger rows go, the held one with the task
			// as any draft does, and DevHub's report; the agent's does not.
			if (close === "dropped")
				run.store.close(task.id, { how: "外す" }, run.clock.now());
			else
				run.store.close(
					task.id,
					{ how: "完了", note: "済み" },
					run.clock.now(),
				);
			expect(run.service.escalations.byId(one.id)?.withdrawn?.note).toBe(
				TASK_CLOSED_NOTE,
			);
			expect(
				run.store
					.rows()
					.filter((row) => row.subject === `task ${String(task.id)}`),
			).toEqual([]);
			expect(run.service.troubles.trouble(devhubs.id)?.handled?.how).toBe(
				"over",
			);
			const moved = run.service.troubles.trouble(trouble.id)!;
			expect(moved).toMatchObject({
				blocking: false,
				about: task.id,
				moved: { by: "devhub" },
			});
			expect(moved.handled).toBeUndefined();
			const own = run.store.requireTask(moved.taskId as TaskId);
			expect(own.tracking).toBe(true);
			// Its age does not take it; its task stays until it is handled.
			run.later(3 * 60 * 60_000);
			run.service.observe();
			await nextMoment();
			expect(run.store.task(own.id)).toBeDefined();
			expect(
				run.service.board
					.taskWire(run.store.task(own.id)!)
					.troubles?.map((each) => each.id),
			).toEqual([trouble.id]);
			run.service.troubles.handleTrouble(trouble.id, "close");
			run.service.observe();
			await nextMoment();
			expect(run.store.task(own.id)).toBeUndefined();
			expect(run.service.taskFinished(own.id)).toBe(true);
		},
	);

	it("puts DevHub's escalation that names no task on a tracking task the graph shows; its withdrawal closes the tracking task with it", async () => {
		const run = world();
		const raised = run.store.raiseByDevhub(
			{
				condition: agentCondition("question_untasked", OTHER, "r1"),
				title: "どのタスクにもないエージェントの質問",
				markdown: "詳細",
			},
			run.clock.now(),
		);
		const on = raised.escalation.taskId;
		const shown = () => {
			const wire = run.service.board.wire();
			return wire.tasks.find((one) => one.id === on);
		};
		expect(shown()?.escalations.map((each) => each.state)).toEqual(["open"]);
		// Its condition read false (the agent asks nothing): withdrawn.
		run.later(61 * 60_000);
		await nextMoment();
		expect(
			escalationState(run.service.escalations.byId(raised.escalation.id)!),
		).toBe("withdrawn");
		expect(shown()).toBeUndefined();
		expect(run.service.taskFinished(on)).toBe(true);
	});

	it("an escalation waiting for screening counts as escalated, by the one predicate: no_progress stands untold, no start_member", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "審査待ち" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.status(ORCH, "working");
		await nextMoment();
		// Raised in its turn: the task's draft.
		const one = run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		const before = run.to.length;
		// Its member's turn ends: shown, to the screening; the leader is
		// busy, so the screening waits.
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"screening",
		);
		run.later(61_000);
		await nextMoment();
		expect(run.to.slice(before).filter((one) => one.agent === WORKER)).toEqual(
			[],
		);
		// No start_member: of the leader's, only its own screening.
		expect(noticesOf(run, task.id).map((one) => one.kind)).toEqual([
			"screening",
		]);
		// The fact stands (the escalation stops only its telling), never told.
		expect(
			forMemberOf(run, task.id).map((one) => [one.kind, one.rungs]),
		).toEqual([["no_progress", undefined]]);
	});

	it("a task with no workflow: its work is free; task done raises its done escalation, 直してほしい keeps it, 完了 closes it through the cleanup", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return ["エージェントを止めた"];
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const declare = async (markdown: string) => {
			const done = await run.inTurn(() =>
				run.service.endings.finishTask(task.id, {
					markdown,
					agentId: WORKER,
				}),
			);
			expect(done.closed).toBeUndefined();
			return run.service.escalations.byId(done.escalation!.id)!;
		};
		const first = await declare(REVIEW_BODY);
		expect(first).toMatchObject({
			kind: "done",
			origin: "member",
			agentId: WORKER,
			question: { options: ["完了", "直してほしい"] },
		});
		// Rule-based: straight to the board, no screening.
		expect(escalationState(first)).toBe("open");
		await run.service.answers.give(first.id, "直してほしい", "直してほしい");
		await nextMoment();
		expect(run.store.task(task.id)).toBeDefined();
		expect(put).toEqual([]);
		// The leader's turn on 直してほしい over, the member declares again.
		run.routerDone();
		const second = await declare(REVIEW_BODY);
		await run.service.answers.give(second.id, "完了", "完了");
		await nextMoment();
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(put).toEqual([task.id]);
	});

	// A close carries nothing for a leader.
	it("完了 pressed alone closes the task and reaches no leader: DevHub's rule is all of it, said in the log", async () => {
		const run = world();
		run.service.leaderTurns.assign(ORCH);
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const done = await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const before = run.to.length;
		await run.service.answers.give(done.escalation!.id, "完了", "完了");
		await loopTurn();
		expect(run.store.task(task.id)).toBeUndefined();
		expect(
			run.to
				.slice(before)
				.filter(
					(one) =>
						one.agent === ORCH &&
						one.text.includes(`!${String(done.escalation!.id)}`),
				),
		).toEqual([]);
		expect(run.logs.join("\n")).toContain("no leader is told");
	});

	it("完了 pressed with words written closes the task, and its words reach the main leader and the log as its supplement", async () => {
		const run = world();
		run.service.leaderTurns.assign(ORCH);
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const done = await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		await run.service.answers.give(
			done.escalation!.id,
			"次は API の移行も",
			"完了",
		);
		await loopTurn();
		expect(run.store.task(task.id)).toBeUndefined();
		const told = run.to
			.filter((one) => one.agent === ORCH)
			.map((one) => one.text)
			.join("\n");
		expect(told).toContain("「完了」 補足「次は API の移行も」");
	});

	it("task done beside the task's shown one is its draft, withdrawing nothing, shown once that one is answered and the leader's turn on it is over: one escalation per task", async () => {
		const run = world({ drafts: true });
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(escalationState(run.service.escalations.byId(asked.id)!)).toBe(
			"open",
		);
		const done = await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
		});
		expect(done.escalation).toMatchObject({ kind: "done", origin: "leader" });
		run.service.observe();
		await nextMoment();
		const state = (id: EscalationId) =>
			escalationState(run.service.escalations.byId(id)!);
		expect([state(asked.id), state(done.escalation!.id)]).toEqual([
			"open",
			"draft",
		]);
		await run.service.answers.give(asked.id, YES_REPLY, YES_REPLY);
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(state(done.escalation!.id)).toBe("draft");
		run.routerDone();
		await nextMoment();
		expect(state(done.escalation!.id)).toBe("open");
	});

	/** A Project workflow with one state that allows task done. */
	const doneWorld = (
		lane: string | undefined,
		extra: {
			readonly done?: "confirm" | "self";
			readonly finishTaskWork?: Parameters<typeof world>[0] extends
				| infer O
				| undefined
				? O extends { finishTaskWork?: infer F }
					? F
					: never
				: never;
		} = {},
	) => {
		const run = world({
			...(extra.finishTaskWork === undefined
				? {}
				: { finishTaskWork: extra.finishTaskWork }),
			items:
				lane === undefined
					? []
					: [issue({ boards: [{ ref: "acme/7", lane }] })],
			workflows: {
				"acme/7": [
					{
						name: "work",
						work: "active",
						primary_entry_point: true,
						entry: { lane: "Work" },
						when: [{ fact: "issue.lane", equals: "Work" }],
					},
					{
						name: "published",
						work: "active",
						done: extra.done ?? "confirm",
						when: [{ fact: "issue.lane", equals: "Review" }],
					},
				],
			},
		});
		const task = run.service.tasks.newTask({ title: "公開", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.observe();
		return { run, task };
	};

	it("task done is never refused for the workflow state: elsewhere than a state with done, or unread, the state is said at the report's head", async () => {
		const elsewhere = doneWorld("Work");
		const noted = await elsewhere.run.inTurn(() =>
			elsewhere.run.service.endings.finishTask(elsewhere.task.id, {
				markdown: BODY,
			}),
		);
		expect(noted).toMatchObject({
			escalation: { kind: "done" },
			note: expect.stringMatching(
				/工程は acme\/7 の「work」のままです \(完了を報告する工程: 「published」/u,
			),
		});
		expect(noted.escalation?.question.markdown).toMatch(/^> 工程は /u);
		const unread = doneWorld(undefined);
		const early = await unread.run.inTurn(() =>
			unread.run.service.endings.finishTask(unread.task.id, { markdown: BODY }),
		);
		expect(early).toMatchObject({
			escalation: { kind: "done" },
			note: expect.stringMatching(/工程はまだ決まっていません/u),
		});
		const allowed = doneWorld("Review");
		const done = await allowed.run.inTurn(() =>
			allowed.run.service.endings.finishTask(allowed.task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		expect(done.escalation).toMatchObject({ kind: "done" });
	});

	it('task done in a done = "self" state closes the task at once, as 「完了」 would: no escalation, the cleanup run, the log has it, the main leader is told nothing', async () => {
		const put: number[] = [];
		const { run, task } = doneWorld("Review", {
			done: "self",
			finishTaskWork: async (one) => {
				put.push(one.id);
				return ["エージェントを止めた"];
			},
		});
		run.service.leaderTurns.assign(ORCH);
		const done = await run.inTurn(() =>
			run.service.endings.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
				raisedBy: WORKER,
			}),
		);
		expect(done.escalation).toBeUndefined();
		expect(done.closed).toMatchObject({ id: task.id });
		expect(run.service.escalations.all()).toEqual([]);
		expect(run.store.task(task.id)).toBeUndefined();
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(put).toEqual([task.id]);
		// Not copied to the main leader (docs/orchestrator.md, "What reaches
		// the main leader"): the log says it.
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH &&
					// Its Issue, still open, is an untracked one: that is said.
					!one.text.startsWith("[devhub.untracked_issues]") &&
					(one.text.includes(`%${String(task.id)}`) ||
						one.text.includes('done = "self"')),
			),
		).toEqual([]);
		const said = run.logs.find(
			(line) =>
				line.startsWith(`[task.done] %${String(task.id)}「`) &&
				line.includes("done declared"),
		);
		expect(said).toContain("published");
		expect(said).toContain(WORKER.slice(0, 8));
	});

	it('task done in a done = "self" state whose cleanup fails (work not pushed) leaves the task open, says nothing closed and tells the main leader nothing', async () => {
		const { run, task } = doneWorld("Review", {
			done: "self",
			finishTaskWork: async () => {
				throw new Error("push していないコミットが 1 件ある");
			},
		});
		run.service.leaderTurns.assign(ORCH);
		await expect(
			run.inTurn(() =>
				run.service.endings.finishTask(task.id, {
					markdown: REVIEW_BODY,
					agentId: WORKER,
					raisedBy: WORKER,
				}),
			),
		).rejects.toThrow(/push していない/u);
		expect(run.store.task(task.id)).toBeDefined();
		expect(
			run.logs.some(
				(line) =>
					line.startsWith(`[task.done] %${String(task.id)}「`) &&
					line.includes("done declared"),
			),
		).toBe(false);
		expect(
			run.to.filter(
				(one) => one.agent === ORCH && one.text.includes('done = "self"'),
			),
		).toEqual([]);
	});

	it('task done in a done = "confirm" state raises the done escalation', async () => {
		const { run, task } = doneWorld("Review", { done: "confirm" });
		const done = await run.inTurn(() =>
			run.service.endings.finishTask(task.id, {
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		);
		expect(done.closed).toBeUndefined();
		expect(done.escalation).toMatchObject({ kind: "done" });
		expect(run.store.task(task.id)).toBeDefined();
	});

	it("the leader's task done on a task with stopped agents needs no --agent: its contact is the task's member; --agent names another of the task's", async () => {
		const leaderDone = (agentId?: AgentId) => {
			const run = world({ strictContact: true });
			const task = run.service.tasks.newTask({ title: "移行" });
			run.store.bind(task.id, { agentId: OTHER, name: "b" }, run.clock.now());
			run.store.bind(task.id, { agentId: WORKER, name: "a" }, run.clock.now());
			return run.service.endings.finishTask(task.id, {
				markdown: REVIEW_BODY,
				raisedBy: ORCH,
				...(agentId === undefined ? {} : { contact: agentId }),
			});
		};
		const named = await leaderDone();
		expect(named.escalation).toMatchObject({
			kind: "done",
			origin: "leader",
			agentId: WORKER,
		});
		const chosen = await leaderDone(OTHER);
		expect(chosen.escalation).toMatchObject({
			origin: "leader",
			agentId: OTHER,
		});
		await expect(leaderDone(ORCH)).rejects.toThrow(
			/のエージェントではありません/u,
		);
	});

	it("an ephemeral task stays off the board, escalates like any task, and closes at once on task done: no done escalation; what was open on it is withdrawn with it", async () => {
		const run = world();
		const task = run.service.tasks.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		const wire = run.service.board.wire();
		expect(wire.tasks.map((t) => t.id)).not.toContain(task.id);
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "確認結果を出してよいか",
			markdown: BODY,
		});
		expect(run.service.escalations.all().map((one) => one.id)).toContain(
			asked.id,
		);
		const done = await run.service.endings.finishTask(task.id, {
			markdown: "確認した",
		});
		expect(done.closed).toBeDefined();
		expect(done.escalation).toBeUndefined();
		expect(run.store.task(task.id)).toBeUndefined();
		// What was open on it goes with it.
		expect(run.service.escalations.byId(asked.id)?.withdrawn?.note).toBe(
			TASK_CLOSED_NOTE,
		);
	});

	it("task done runs the same cleanup: an ephemeral task closes when asked, its agents stopped first", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.tasks.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		run.service.observe();
		await nextMoment();
		// Not by the pass: only when task done asks.
		expect(run.store.task(task.id)).toBeDefined();
		expect(put).toEqual([]);
		await run.service.endings.finishTask(task.id, { markdown: "確認した" });
		expect(put).toEqual([task.id]);
		expect(run.service.taskFinished(task.id)).toBe(true);
	});

	it("an ephemeral task closes by itself once its member stops with nothing open on it: its agents stopped, its member never nagged", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.tasks.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.later(61_000);
		await nextMoment();
		// At work: open.
		expect(run.store.task(task.id)).toBeDefined();
		run.status(WORKER, "idle");
		run.later(61_000);
		await nextMoment();
		await nextMoment();
		expect(put).toEqual([task.id]);
		expect(run.service.taskFinished(task.id)).toBe(true);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			),
		).toEqual([]);
	});

	it("an ephemeral task stays open while its member's background work runs or is still to be told it, and closes once it is at rest", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.tasks.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.later(61_000);
		await nextMoment();
		// Its turn is over, a subagent of it works on.
		run.status(WORKER, "background");
		run.later(61_000);
		await nextMoment();
		await nextMoment();
		expect(put).toEqual([]);
		expect(run.store.task(task.id)).toBeDefined();
		// The turn on the subagent's result.
		run.status(WORKER, "working");
		run.later(61_000);
		await nextMoment();
		expect(put).toEqual([]);
		run.status(WORKER, "idle");
		run.later(61_000);
		await nextMoment();
		await nextMoment();
		expect(put).toEqual([task.id]);
	});

	it("an ephemeral task with an escalation open stays open when its member stops: the master's answer comes first", async () => {
		const put: number[] = [];
		const run = world({
			finishTaskWork: async (task) => {
				put.push(task.id);
				return [];
			},
		});
		const task = run.service.tasks.newTask({
			title: "定時の確認",
			ephemeral: true,
		});
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		// Raised in its turn: the task's draft, shown once it stops.
		const asked = run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "確認結果を出してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		run.status(WORKER, "idle");
		run.later(10 * 60_000);
		await nextMoment();
		expect(put).toEqual([]);
		expect(run.store.task(task.id)).toBeDefined();
		expect(run.service.escalations.byId(asked.id)?.withdrawn).toBeUndefined();
	});

	it("done withdraws a question still open on it, and leaves the board's open lanes", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		closeInStore(run, task.id, "やめた");
		expect(run.service.escalations.byId(one.id)?.withdrawn?.note).toBe(
			TASK_CLOSED_NOTE,
		);
		expect(run.store.tasks()).toEqual([]);
		expect(() =>
			run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: "q",
				markdown: BODY,
			}),
		).toThrow(/は終わっています/u);
	});

	it("a done task leaves the store at once; a done predecessor is just an edge gone", async () => {
		const run = world();
		const first = run.service.tasks.newTask({ title: "土台" });
		const second = run.service.tasks.newTask({ title: "上物" });
		run.store.addEdges(
			[{ from: taskRef(first.id), to: taskRef(second.id) }],
			run.clock.now(),
		);
		closeInStore(run, first.id);
		// Gone with its edge: the next is free.
		expect(run.store.tasks().map((one) => one.id)).toEqual([second.id]);
		expect(run.store.file.edges).toEqual([]);
		expect(run.service.tasks.plan().taskState(second.id)).toBe("runnable");
		// Closed is not gone: what it was, and nothing changed.
		await expect(
			run.service.endings.finishTask(first.id, { markdown: "again" }),
		).rejects.toThrow(
			/^%1 「土台」: \S+ に 完了 で閉じました.*。閉じたものは読むだけで、何も変えていません/u,
		);
		// An edge from a finished task holds nothing.
		const third = run.service.tasks.newTask({ title: "次" });
		run.store.addEdges(
			[{ from: taskRef(first.id), to: taskRef(third.id) }],
			run.clock.now(),
		);
		expect(run.service.tasks.plan().taskState(third.id)).toBe("runnable");
	});

	it("binds an agent to one open task at a time; resume finds the task's latest", async () => {
		const run = world();
		const a = run.service.tasks.newTask({ title: "A" });
		const b = run.service.tasks.newTask({ title: "B" });
		run.service.tasks.bindTask(a.id, WORKER);
		run.service.tasks.bindTask(b.id, WORKER);
		expect(run.store.task(a.id)!.agents).toEqual([]);
		expect(run.service.members.taskOf(WORKER)?.id).toBe(b.id);
		expect(run.service.tasks.resumeTarget(`%${String(b.id)}`)).toMatchObject({
			task: { id: b.id },
			agent: { agentId: WORKER },
			live: WORKER,
		});
		expect(() => run.service.tasks.resumeTarget(`%${String(a.id)}`)).toThrow(
			/にはエージェントがいません。始めてください/u,
		);
		// A session id names no task's agent: the caller resumes it as a session.
		expect(run.service.tasks.resumeTarget("ses-1234")).toBeUndefined();
	});

	it("names the task's member, whatever the others did or the latest escalation's contact", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.store.bind(task.id, { agentId: OTHER, name: "b" }, run.clock.now());
		run.store.bind(task.id, { agentId: WORKER, name: "a" }, run.clock.now());
		expect(run.service.tasks.resumeTarget(`%${String(task.id)}`)).toMatchObject(
			{
				agent: { agentId: WORKER },
				pick: { agent: { agentId: WORKER }, others: [{ agentId: OTHER }] },
			},
		);
		// The other one's work does not make it the one.
		run.status(OTHER, "working");
		run.status(OTHER, "idle");
		expect(run.service.tasks.pickAgent(task.id)?.agent.agentId).toBe(WORKER);
		// Nor does the latest question's contact.
		await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
			agentId: OTHER,
		});
		expect(run.service.tasks.resumeTarget(`%${String(task.id)}`)).toMatchObject(
			{
				agent: { agentId: WORKER },
			},
		);
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).memberAgentId,
		).toBe(WORKER);
		// An earlier one bound again is it.
		run.store.bind(task.id, { agentId: OTHER, name: "b" }, run.clock.now());
		expect(run.service.tasks.resumeTarget(`%${String(task.id)}`)).toMatchObject(
			{
				agent: { agentId: OTHER },
			},
		);
	});

	it("keeps a stopped agent's sessions, and takes a resumed one in its place", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		const said = { name: "fix", named: true, session: sessionId("s1") };
		const live = followed(WORKER, said);
		observeAll(run, [live]);
		// The observation that stops it answers it, for main to ask once
		// what its CLI keeps; later ones do not again.
		const justStopped = run.store.observe(
			[],
			() => HERE,
			run.clock.now(),
			new Set(),
		);
		expect(justStopped.map((one) => one.agentId)).toEqual([WORKER]);
		expect(
			run.store.observe([], () => HERE, run.clock.now(), new Set()),
		).toEqual([]);
		const stopped = run.store.task(task.id)!.agents[0]!;
		expect(stopped).toMatchObject({ sessions: ["s1"], folder: "/w" });
		expect(stopped.stoppedAt).toBeDefined();
		// Its CLI no longer keeps the session: the record says so, for that
		// session only.
		run.store.sessionGone(WORKER, sessionId("other"));
		expect(run.store.task(task.id)!.agents[0]!.sessionGone).toBeUndefined();
		run.store.sessionGone(WORKER, sessionId("s1"));
		expect(run.store.task(task.id)!.agents[0]!.sessionGone).toBe("s1");
		// Its folder found a file: the record says so, for that folder only.
		const file = { kind: "folder_file", folder: "/w" } as const;
		run.store.folderGone(WORKER, "/other", file);
		expect(run.store.task(task.id)!.agents[0]!.folderGone).toBeUndefined();
		run.store.folderGone(WORKER, "/w", file);
		expect(run.store.task(task.id)!.agents[0]!.folderGone).toEqual(file);
		// Running it again drops both.
		observeAll(run, [followed(anAgentId("new-id"), said)]);
		expect(run.store.task(task.id)!.agents.map((one) => one.agentId)).toEqual([
			"new-id",
		]);
		expect(run.store.task(task.id)!.agents[0]!.sessionGone).toBeUndefined();
		expect(run.store.task(task.id)!.agents[0]!.folderGone).toBeUndefined();
	});

	it("carries the obstacle of a record without where it ran to the board, as not resumable", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		observeAll(run, [
			followed(WORKER, { name: "fix", named: true, session: sessionId("s1") }),
		]);
		// Its Agent closes: only a closed one is resumable.
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run, []);
		const obstacle = { kind: "place_unknown", agent: "fix" } as const;
		run.service.members.setResumeObstacles(new Map([[WORKER, obstacle]]));
		expect(
			run.service.board.taskWires().find((one) => one.id === task.id)!
				.agents[0],
		).toMatchObject({ resumable: false, obstacle });
	});

	it("carries what a task's agent runs on to the board: its session's words, kept once stopped; of one that never said, the model it was started on", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		const said = { name: "fix", named: true, session: sessionId("s1") };
		const live = followed(WORKER, said);
		const runsOf = () =>
			run.service.board.taskWire(run.store.task(task.id)!).agents[0]!.runs;
		observeAll(run, [live]);
		expect(runsOf()).toBeUndefined();
		observeAll(run, [live], { ...HERE, model: "opus" });
		expect(runsOf()).toEqual({ model: "opus" });
		const runs = { model: "Opus 4.5", effort: "high" };
		observeAll(run, [followed(WORKER, { ...said, runs })], {
			...HERE,
			model: "opus",
		});
		expect(runsOf()).toEqual(runs);
		observeAll(run, []);
		expect(runsOf()).toEqual(runs);
	});
});

describe("priority moves from the graph", () => {
	it("saves each move and debounces only the net changes for the leader", () => {
		const run = world();
		const first = run.service.tasks.newTask({ title: "First" }).id;
		const second = run.service.tasks.newTask({ title: "Second" }).id;
		const third = run.service.tasks.newTask({ title: "Third" }).id;
		const initial = run.store.planOrder;
		expect(initial.slice(-3)).toEqual([first, second, third]);

		run.service.tasks.moveTaskFromGraph(third, first, true);
		expect(run.store.planOrder.slice(-3)).toEqual([third, first, second]);
		run.pass(400);
		run.service.tasks.moveTaskFromGraph(third, first, false);
		expect(run.store.planOrder.slice(-3)).toEqual([first, third, second]);
		run.pass(400);
		expect(run.of("person.changed_priority")).toEqual([]);
		run.pass(200);
		expect(run.of("person.changed_priority").map(({ event }) => event)).toEqual(
			[{ type: "person.changed_priority", pairs: [[third, second]] }],
		);
	});

	it("ignores canceled and stale moves and keeps CLI priority edits quiet", () => {
		const run = world();
		const first = run.service.tasks.newTask({ title: "First" }).id;
		const second = run.service.tasks.newTask({ title: "Second" }).id;
		const initial = run.store.planOrder;
		run.service.tasks.moveTaskFromGraph(second, first, true);
		run.service.tasks.moveTaskFromGraph(second, first, false);
		run.service.tasks.moveTaskFromGraph(second, first, false);
		expect(() =>
			run.service.tasks.moveTaskFromGraph(second, taskId(9999), true),
		).toThrow("もう開いていません");
		expect(run.store.planOrder).toEqual(initial);
		run.service.tasks.setPriorityOrder([...initial].reverse());
		run.pass(1000);
		expect(run.of("person.changed_priority")).toEqual([]);
	});
});

describe("a task's place in the execution order", () => {
	it("says each task's state by the one function: 処理中, 確認中 for one the leader is asked about, 回答待ち", async () => {
		const run = world({ maxRunning: 2 });
		const working = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(working.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		const ids = ["一", "二", "三"].map(
			(title) => run.service.tasks.newTask({ title }).id,
		);
		const asking = run.service.tasks.newTask({ title: "聞いている" });
		run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: asking.id,
			title: "q",
			markdown: BODY,
		});
		await nextMoment();
		const state = (id: TaskId) =>
			run.service.board.taskWire(run.store.task(id)!).state;
		run.service.observe();
		await nextMoment();
		expect(state(working.id)).toEqual({ kind: "processing" });
		// Tasks with no owner go to the leader to start one: never 放置, and
		// never a queue position, slots free or not.
		for (const one of ids.map(state)) expect(one.kind).toBe("checking");
		// Waiting for the person's answer: no slot.
		expect(state(asking.id)).toEqual({ kind: "answer" });
	});
});

describe("the plan order: the one priority list", () => {
	it("hands unassigned tasks to the leader in plan order in full and saving", () => {
		for (const mode of ["full", "saving"] as const) {
			const run = world();
			run.service.modes.setMode(mode);
			const a = run.service.tasks.newTask({ title: "A" });
			const b = run.service.tasks.newTask({
				title: "B",
				priority: { before: a.id },
			});
			run.sent.length = 0;
			run.service.observe();
			const asks = run.sent.filter((one) => one.startsWith("[task.notice]"));
			expect(asks.map((one) => /%(\d+)/u.exec(one)?.[1])).toEqual([
				String(b.id),
				String(a.id),
			]);
			expect(
				run.service.board.wire().tasks.map((one) => one.state.kind),
			).not.toContain("neglected");
		}
	});
});

describe("what moved between two reviews", () => {
	it("says a task's new state by its own word", () => {
		const review = (kind: TaskStateKind) => ({
			tasks: new Map([[taskId(1), { rev: 1, agents: 0 }]]),
			edges: "",
			met: new Set<GateId>(),
			gates: 0,
			risks: new Map(),
			order: [taskId(1)],
			person: 0,
			states: new Map([[taskId(1), kind]]),
			overdue: new Set<GateId>(),
		});
		expect(reviewChanges(review("processing"), review("waiting"))).toEqual([
			"%1 待機に",
		]);
	});
});

describe("the plan order's inversions", () => {
	it("names a task that cannot move ranked above one that can, with why; none when the stuck ones are last", () => {
		const states = new Map<TaskId, TaskStateKind>([
			[taskId(1), "waiting"],
			[taskId(2), "answer"],
			[taskId(3), "processing"],
			[taskId(4), "checking"],
			[taskId(5), "processing"],
		]);
		const overdue = [
			{ id: gateId(3), blocks: [taskId(4)] },
			{ id: gateId(8), blocks: [taskId(4), taskId(7)] },
		];
		expect(
			orderInversions(
				[taskId(1), taskId(2), taskId(3), taskId(4), taskId(5)],
				states,
				overdue,
			),
		).toEqual([
			"%1 (待機) が %3 (処理中) より上",
			"%2 (回答待ち) が %3 (処理中) より上",
			`%4 (確認中: ${gateMark(gateId(3))}、${gateMark(gateId(8))} 予定超過) が %5 (処理中) より上`,
		]);
		// Stuck ones last, closed ones skipped: nothing to say.
		expect(
			orderInversions(
				[taskId(9), taskId(3), taskId(5), taskId(1), taskId(2)],
				states,
				[],
			),
		).toEqual([]);
	});

	it("says at most six, then a count", () => {
		const order = Array.from({ length: 9 }, (_, at) => taskId(at + 1));
		const states = new Map<TaskId, TaskStateKind>(
			order.map((id) => [id, id === 9 ? "processing" : "waiting"]),
		);
		const out = orderInversions(order, states, []);
		expect(out).toHaveLength(7);
		expect(out[6]).toBe("ほか 2 件");
	});
});
