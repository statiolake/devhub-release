import { nextMoment } from "../../model/waiting.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import { escalationId } from "../../model/orchestrationIds.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { answerAbout, answeredNext } from "./eventWords.js";
import { charterFor } from "./orchestratorCharter.js";
import { directEnterMessage, directLeaveMessage } from "./memberMessages.js";
import { describe, expect, it } from "vitest";
import { taskRef } from "../../model/plan.js";
import { YES_REPLY } from "../../model/escalationKinds.js";
import {
	withoutMemory,
	onTracking,
	ORCH,
	WORKER,
	OTHER,
	world,
	REC,
	BODY,
} from "./orchestratorWorld.testKit.js";

describe("the person's words", () => {
	it("an answer goes at once as their own words, not in the template, and counts as read", async () => {
		const run = world({ prompt: "TEMPLATE {EVENT}" });
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answers.give(one.id, "月曜に");
		// The answer is whole; the main leader carries it, so it gets the
		// answer there, once: no copy besides;
		// after the words, as DevHub's, what it does with them.
		expect(run.sent.map(withoutMemory)).toEqual([
			`!1 「月曜に」\n${answerAbout({ id: task.id, title: "移行" }, escalationId(1), "本番DB")}`,
			answeredNext(one.id),
		]);
		expect(run.store.escalation(one.id)?.leaderTold).toBeDefined();
		expect(run.store.escalation(one.id)?.leaderCopy).toBeUndefined();
		expect(run.read).toEqual([[ORCH, one.id]]);
	});

	it("an escalation touches no gate: the gate before its task stays, and the answer says nothing of gates", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の承認" }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		expect(run.service.gates.all().map((gate) => gate.id)).toEqual([1]);
		await run.service.answers.give(one.id, "月曜に");
		expect(run.service.gates.all().map((gate) => gate.id)).toEqual([1]);
		expect(run.sent.join("\n")).not.toContain("ゲート");
	});

	it("an answer goes while off, as in full", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		// Shown before off (off pauses its screening, as every one's).
		const one = run.service.escalations.raise({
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
		run.service.modes.setMode("off");
		await nextMoment();
		await run.service.answers.give(one.id, YES_REPLY, YES_REPLY);
		await nextMoment();
		expect(run.sent.map(withoutMemory)).toEqual([
			`!1 「${YES_REPLY}」\n${answerAbout({ id: task.id, title: "移行" }, escalationId(1), "q")}\n推奨どおり: 推奨どおりに進める`,
			answeredNext(one.id),
		]);
	});

	it("are not told for a maintenance turn, or for an agent the orchestrator set going", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.directTalk.personSent(WORKER);
		run.status(WORKER, "working", true);
		run.status(WORKER, "idle");
		run.status(WORKER, "working");
		await nextMoment();
		expect(run.of("task.human_direct")).toEqual([]);
		// Not the person's words: the question stays open.
		expect(
			run.service.escalations.all().every((one) => one.answer === undefined),
		).toBe(true);
		expect(run.service.directTalk.isDirectTalk(WORKER)).toBe(true);
	});
});

describe("direct talk: the person talking to an agent the orchestrator manages", () => {
	// What is on the person's board about the task: nothing the talk put.
	// What is raised about the person's tasks: not DevHub's own on a
	// tracking task (a leader turn unseen, say).
	const ruled = (run: ReturnType<typeof world>) =>
		escalationsShown(run.service).filter((one) => !onTracking(run, one));
	const talkOf = (run: ReturnType<typeof world>, id: number) =>
		tasksIn(run.service.board.wire(), "moving")
			.find((one) => one.id === id)
			?.agents.find((one) => one.agentId === WORKER)?.directTalk;

	it("writing to a task's agent starts direct talk: a fact on the agent, the notice before their words, no escalation", async () => {
		const run = world({ personSaid: "テストも足して" });
		const task = run.service.tasks.newTask({ title: "移行" });
		run.store.bind(task.id, { agentId: OTHER, name: "b" }, run.clock.now());
		run.store.bind(task.id, { agentId: WORKER, name: "a" }, run.clock.now());
		expect(run.service.board.wire().agentStates[WORKER]?.canDirectTalk).toBe(
			true,
		);
		expect(run.service.directTalk.personSent(WORKER)).toBe(
			directEnterMessage(),
		);
		for (let i = 0; i < 3; i++) {
			// Already on: nothing more goes before their words.
			if (i > 0)
				expect(run.service.directTalk.personSent(WORKER)).toBeUndefined();
			run.status(WORKER, "working");
			await nextMoment();
			run.status(WORKER, "idle");
			await nextMoment();
		}
		// Returned for the composer, not sent on its own.
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.service.escalations.all()).toEqual([]);
		expect(run.service.directTalk.isDirectTalk(WORKER)).toBe(true);
		expect(run.service.board.wire().agentStates[WORKER]?.direct).toBe(true);
		expect(run.service.directTalk.isDirectTalk(OTHER)).toBe(false);
		// The task's state, not an escalation: 直接会話中, on the agent's entry.
		expect(run.service.states.all().get(task.id)).toEqual({ kind: "direct" });
		expect(talkOf(run, task.id)).toEqual(expect.any(Number));
	});

	it("switched on from the banner, tells the agent; switched off, the member is told and the leader catches up by direct_talk", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.directTalk.setDirectTalk(WORKER, true);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{ agent: WORKER, text: directEnterMessage() },
		]);
		expect(ruled(run)).toEqual([]);
		run.to.length = 0;
		run.service.directTalk.setDirectTalk(WORKER, false);
		await nextMoment();
		expect(run.service.directTalk.isDirectTalk(WORKER)).toBe(false);
		expect(talkOf(run, task.id)).toBeUndefined();
		// The member is told by the loop (the task's instruction, DevHub's).
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([
			{
				agent: WORKER,
				text: directLeaveMessage(),
			},
		]);
		// The leader catches up by the notice `direct_talk`: a leader turn
		// about the task, never an escalation — once the member's turn on
		// DevHub's words is over (nothing is told while anyone works on it).
		expect(run.service.escalations.all()).toEqual([]);
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[task.notice] %${String(task.id)}`) &&
					text.includes("direct_talk"),
			);
		expect(told()).toEqual([]);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await nextMoment();
		expect(told()).toHaveLength(1);
		expect(told()[0]).toContain("マスターの直接会話が終わりました");
		expect(run.of("person.answered")).toEqual([]);
		// Off again: nothing more.
		run.service.directTalk.setDirectTalk(WORKER, false);
		await nextMoment();
		expect(told()).toHaveLength(1);
	});

	it("holds back what DevHub sends the agent while on — no nag, no stalled, however long — and lets it go after; the person's own instruction goes at once", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.directTalk.setDirectTalk(WORKER, true);
		run.to.length = 0;
		// The person's words are no event: never held,
		// not even by their own talk with the member.
		run.service.memberWords.instruct(task.id, "テストを足して");
		await nextMoment();
		expect(
			run.to
				.filter((one) => one.agent === WORKER)
				.map((one) => one.text)
				.join("\n"),
		).toContain("テストを足して");
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		run.to.length = 0;
		for (let pass = 0; pass < 4; pass++) {
			run.later(60 * 60_000);
			run.service.observe();
			await nextMoment();
		}
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(ruled(run)).toEqual([]);
		// Off: messages reach it again, the loop's.
		run.service.directTalk.setDirectTalk(WORKER, false);
		await nextMoment();
		const sent = run.to.filter((one) => one.agent === WORKER);
		expect(sent.map((one) => one.text).join("\n")).toContain(
			directLeaveMessage(),
		);
	});

	it("keeps the task's open report when switched on, and starts nothing for an agent neither managed nor bound, nor for the orchestrator", async () => {
		const run = world({
			personSaid: "やっぱり staging だけで",
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
		});
		run.service.directTalk.personSent(WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		expect(run.service.escalations.byId(one.id)).toBeDefined();
		expect(run.service.directTalk.isDirectTalk(WORKER)).toBe(true);
		// Managed on no task: nothing to hold, the words just go.
		const loose = world();
		await loose.service.leaderTurns.handedOver(WORKER);
		expect(loose.service.directTalk.personSent(WORKER)).toBeUndefined();
		expect(loose.service.directTalk.isDirectTalk(WORKER)).toBe(false);
		const quiet = world();
		expect(quiet.service.directTalk.personSent(OTHER)).toBeUndefined();
		quiet.status(OTHER, "working");
		expect(quiet.service.directTalk.personSent(ORCH)).toBeUndefined();
		await nextMoment();
		expect(ruled(quiet)).toEqual([]);
		expect(quiet.service.board.wire().agentStates[OTHER]).toBeUndefined();
	});

	it("keeps an agent it could not put under management on its row while that fails, and lets it go once done or not tried", () => {
		const run = world();
		run.status(OTHER, "idle");
		expect(run.service.board.adoptionFailed(OTHER, "refused")).toBe(true);
		expect(run.service.board.adoptionFailed(OTHER, "refused")).toBe(false);
		expect(run.service.board.wire().agentStates[OTHER]?.notManaged).toBe(
			"refused",
		);
		run.service.board.adoptionTried(new Set([OTHER]));
		expect(run.service.board.wire().agentStates[OTHER]?.notManaged).toBe(
			"refused",
		);
		run.service.board.adoptionDone(OTHER);
		expect(run.service.board.wire().agentStates[OTHER]).toBeUndefined();
		expect(run.service.board.adoptionFailed(OTHER, "gone")).toBe(true);
		run.service.board.adoptionTried(new Set());
		expect(run.service.board.wire().agentStates[OTHER]).toBeUndefined();
	});
});

describe("an agent the person hands over from the window", () => {
	it("tells the orchestrator at once who it is, where, what it was doing, and to adopt it", async () => {
		const run = world({
			personSaid: "ログインの 500 を直して",
		});
		run.invariant.managed.add(WORKER);
		await run.service.leaderTurns.handedOver(WORKER, "fix/login");
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]).toContain(
			`マスターが agent=a1b2c3d4 (agent a1, ws=w, branch=fix/login) をあなたの管理下に移しました。agent read a1b2c3d4 で確かめ、タスクに task bind してください。devhub:agent/${WORKER}`,
		);
		expect(run.sent[0]).toContain("状態: idle。");
		expect(run.sent[0]).toContain("最後の依頼:「ログインの 500 を直して」");
		expect(run.sent[0]).not.toContain("紐づき済み");
		// With no task to bind it to, the charter (6) has it make one.
		expect(charterFor("fork", "devhub")).toContain("なければ task new");
		expect(run.of("person.manage_agent")[0]?.fate).toBe("delivered");
	});

	it("says nothing about the orchestrator itself", async () => {
		const run = world();
		await run.service.leaderTurns.handedOver(ORCH);
		expect(run.sent).toEqual([]);
		expect(run.of("person.manage_agent")).toEqual([]);
	});

	it("is not held by saving, nor while off: the person did it", async () => {
		const run = world();
		run.invariant.managed.add(WORKER);
		run.service.modes.setMode("saving");
		run.sent.length = 0;
		await run.service.leaderTurns.handedOver(WORKER);
		expect(
			run.sent.filter((text) => text.includes("管理下に移しました")),
		).toHaveLength(1);
		run.service.modes.setMode("off");
		// One turn per subject: the router ends its turns on the agent.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		run.sent.length = 0;
		await run.service.leaderTurns.handedOver(WORKER);
		expect(
			run.sent.filter((text) => text.includes("管理下に移しました")),
		).toHaveLength(1);
		expect(run.of("person.manage_agent").at(-1)).toMatchObject({
			fate: "delivered",
		});
	});
});
