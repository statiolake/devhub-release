import { itemAt } from "../../model/github.testKit.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { entryId } from "../../model/conversation.js";
import { type AgentId, sessionId, type TaskId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { memberCondition, agentMarked } from "../../model/condition.js";
import { describe, expect, it } from "vitest";
import { limitOver } from "../../model/conversationReadings.js";
import { bothRead } from "../../model/refusal.js";
import { TaskStore } from "./taskStore.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import type { StartCommand } from "../cli/tell/call.js";
import { RUNNING_NOTE } from "../../model/forMaster.js";
import { isHeld, isPending } from "../../model/escalations.js";
import { LIMIT_WAIT, LIMIT_REOPEN } from "../../model/escalationKinds.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { troubleButtons, troubleOpen } from "../../model/troubles.js";
import { HANDOVER_MS } from "./handover.js";
import {
	aWorldAgent,
	followed,
	observeAll,
	newAgent,
	noticesOf,
	WORKER,
	OTHER,
	closeInStore,
	world,
	BODY,
	ISSUE_URL,
	issue,
	agentIn,
	toldTo,
	taskWithMember,
	closeIn,
} from "./orchestratorWorld.testKit.js";

describe("a member stopped at its CLI's usage limit (docs/orchestrator.md, 「Usage limits」)", () => {
	const RESET_IN = 3 * 60 * 60_000;
	const CODEX_SAID =
		"You've hit your usage limit. Upgrade to Pro, or try again at 5:18 AM.";
	/** Its Codex conversation stands so. */
	const stopAtLimit = (
		run: ReturnType<typeof world>,
		id: AgentId,
		resetsAt: number | undefined,
		entry = entryId("t1"),
	) => {
		const agent = agentIn(run, id);
		agent.kind = "codex";
		run.status(id, "error");
		agent.lastTurn = {
			outcome: "failed",
			stopped: {
				kind: "limit",
				entry,
				resetsAt,
				over: limitOver(resetsAt, run.clock.now()),
				detail: CODEX_SAID,
			},
		};
		run.service.observe();
	};
	const atWork = (run: ReturnType<typeof world>, id: AgentId) => {
		delete agentIn(run, id).lastTurn;
		run.status(id, "working");
	};
	const usageLimits = (run: ReturnType<typeof world>) =>
		run.service.escalations.all().filter((one) => one.kind === "usage_limit");
	const setup = (
		options: Parameters<typeof world>[0] = {},
		ports: Partial<OrchestratorServicePorts> = {},
	) => {
		const starts: { taskId: TaskId; start: StartCommand }[] = [];
		const left: { members: ReadonlySet<string> } = { members: new Set() };
		const run = world({
			maxRunning: 1,
			runStart: (taskId, start) => {
				starts.push({ taskId, start });
				return Promise.resolve("started");
			},
			...options,
			ports: {
				limitResumeWords: () => "上限のあとは続けて",
				membersAre: (ids) => {
					left.members = ids;
				},
				...ports,
			},
		});
		return { run, starts, left };
	};
	/** Task A, its start handed over, its agent come up and stopped at once. */
	const stoppedAtStart = async (
		run: ReturnType<typeof world>,
		starts: readonly { taskId: TaskId }[],
	) => {
		const a = run.service.tasks.newTask({ title: "上限で止まる" });
		run.service.memberWords.runBackground(a.id, newAgent(a.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id]);
		run.service.tasks.bindTask(a.id, WORKER);
		const resetsAt = run.clock.now() + RESET_IN;
		stopAtLimit(run, WORKER, resetsAt);
		return { a, resetsAt };
	};

	it("raises a usage_limit on its task — the CLI, the reset, the task — and the task holds no slot", async () => {
		const { run, starts, left } = setup();
		const b = run.service.tasks.newTask({ title: "次のタスク" });
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		// Queued behind the one slot, which A's stopped member does not hold.
		run.service.memberWords.runBackground(b.id, newAgent(b.number));
		run.later(1_000);
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id]);
		const raised = usageLimits(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: a.id,
			agentId: WORKER,
			question: { options: [LIMIT_WAIT, LIMIT_REOPEN] },
		});
		expect(raised[0]!.question.markdown).toContain(
			"codex の使用上限で止まりました",
		);
		expect(raised[0]!.question.markdown).toContain(`%${String(a.number)}`);
		expect(raised[0]!.question.markdown).toContain(CODEX_SAID);
		expect(run.service.ledger.limitOf(a.id)).toMatchObject({
			marks: { agentId: WORKER, cli: "codex" },
			until: resetsAt,
		});
		// When it goes on is left to the Orchestrator, not to the clock.
		expect([...left.members]).toEqual([WORKER]);
		// Nothing goes to the stopped member, and no failed start is said.
		run.later(HANDOVER_MS);
		await nextMoment();
		expect(toldTo(run, WORKER)).toEqual([]);
		expect(noticesOf(run, a.id).map((one) => one.kind)).toEqual([]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "answer",
		});
		// A failure that is no usage limit stays what it was: no stop
		// stands, nothing is raised, and the loop tells its member no_progress as before.
		const other = setup({ maxRunning: 5 });
		const task = taskWithMember(other.run, { title: "ほかの失敗" });
		other.run.status(WORKER, "working");
		other.run.status(WORKER, "error");
		other.run.later(1_000);
		await nextMoment();
		expect(usageLimits(other.run)).toEqual([]);
		expect(other.run.service.ledger.limitOf(task.id)).toBeUndefined();
		expect(toldTo(other.run, WORKER).map((one) => one.text)).toEqual([
			expect.stringContaining("%1: 作業が止まっています"),
		]);
	});

	it("is never 処理中 while its member stands stopped: a run accepted for it meanwhile is no work", async () => {
		const { run, starts } = setup({
			// The run never comes up: it stays accepted, or handed over.
			runStart: (taskId, start) => {
				starts.push({ taskId, start });
				return new Promise(() => undefined);
			},
		});
		// Its start never comes up: a run accepted for it, in flight while
		// its member stands stopped (one start in flight per task, so this
		// one is the run).
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await nextMoment();
		expect(() =>
			run.service.memberWords.runBackground(a.id, newAgent(a.number)),
		).toThrow(/にはもう始めているもの/u);
		// Its escalation is the person's: 回答待ち, not 処理中.
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "answer",
		});
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_WAIT, LIMIT_WAIT);
		await nextMoment();
		run.routerDone();
		run.later(1_000);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "waiting",
			on: { kind: "usage", cli: "codex", resetsAt },
		});
	});

	it("「上限回復まで待つ」: the task waits, holding no slot, and its member is resumed once the limit resets, in a slot again", async () => {
		const { run, starts } = setup();
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_WAIT, LIMIT_WAIT);
		// Pressed alone, DevHub's rule is all of it: no leader is told.
		//
		await nextMoment();
		expect(run.store.task(a.id)?.escalationAnswers).toBeUndefined();
		expect(run.logs.join("\n")).toContain(
			`!${String(limit!.number)}: 「${LIMIT_WAIT}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
		);
		run.routerDone();
		run.later(1_000);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "waiting",
			on: { kind: "usage", cli: "codex", resetsAt },
		});
		// While it waits another task takes the one slot, and ends.
		const b = run.service.tasks.newTask({ title: "次のタスク" });
		run.service.memberWords.runBackground(b.id, newAgent(b.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id]);
		run.service.tasks.bindTask(b.id, OTHER);
		run.status(OTHER, "working");
		closeInStore(run, b.id);
		run.status(OTHER, "idle");
		expect(toldTo(run, WORKER)).toEqual([]);
		// The reset comes: its timer brings the pass, and the member goes on.
		run.pass(RESET_IN + 60_000);
		await nextMoment();
		const resumed = toldTo(run, WORKER);
		expect(resumed).toHaveLength(1);
		expect(resumed[0]!.text).toContain("上限のあとは続けて");
		// It holds a slot again: a start queued now waits for it.
		const c = run.service.tasks.newTask({ title: "その次" });
		run.service.memberWords.runBackground(c.id, newAgent(c.number));
		atWork(run, WORKER);
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id]);
		expect(run.service.ledger.limitOf(a.id)).toBeUndefined();
		// Its work done, the slot frees.
		closeInStore(run, a.id);
		run.status(WORKER, "idle");
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id, c.id]);
	});

	it("leaves its going on to the clock once its task is closed, or is a tracking one", async () => {
		const { run, starts, left } = setup();
		const { a } = await stoppedAtStart(run, starts);
		expect([...left.members]).toEqual([WORKER]);
		// Whether it stands stopped is nothing to that: it is so of every member.
		atWork(run, WORKER);
		expect([...left.members]).toEqual([WORKER]);
		closeInStore(run, a.id);
		run.later(1_000);
		expect([...left.members]).toEqual([]);
	});

	it("goes by the reset its conversation says later, and names none it was not told", async () => {
		const { run } = setup();
		const a = taskWithMember(run, { title: "上限で止まる" });
		stopAtLimit(run, WORKER, undefined);
		const until = () => run.service.ledger.limitOf(a.id)?.until;
		expect(until()).toBeUndefined();
		expect(usageLimits(run)[0]!.question.markdown).toContain("リセット: 不明");
		const later = run.clock.now() + 2 * RESET_IN;
		for (const resetsAt of [run.clock.now() + RESET_IN, later]) {
			stopAtLimit(run, WORKER, resetsAt);
			expect(until()).toBe(resetsAt);
		}
		// Known no more after a restart of DevHub: what was said of it stands.
		stopAtLimit(run, WORKER, undefined);
		expect(until()).toBe(later);
	});

	it("the person's words waiting in its conversation do not keep the leader from being told what stands on the task, once, while it waits on the reset", async () => {
		const { run } = setup({
			items: [issue()],
			workflows: {
				"acme/7": [
					{
						name: "work",
						work: "active",
						when: [{ fact: "issue.lane", equals: "Todo" }],
					},
				],
			},
			// Its CLI takes nothing until the reset.
			taken: (agent) =>
				agent === WORKER ? new Promise(() => undefined) : undefined,
		});
		const a = taskWithMember(run, { title: "A", issue: itemAt(ISSUE_URL) });
		stopAtLimit(run, WORKER, run.clock.now() + RESET_IN);
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_WAIT, LIMIT_WAIT);
		await nextMoment();
		run.service.memberWords.instruct(a.id, "こちらを先に");
		await nextMoment();
		expect(toldTo(run, WORKER).map((one) => one.text)).toEqual([
			expect.stringContaining("こちらを先に"),
		]);
		// Its card moves to a lane no state of the workflow reads.
		run.invariant.items = [
			issue({ boards: [{ ref: "acme/7", lane: "Other" }] }),
		];
		run.service.githubPolled();
		run.later(1_000);
		await nextMoment();
		run.routerDone();
		expect(noticesOf(run, a.id)).toEqual([
			expect.objectContaining({
				kind: "workflow_unmatched",
				rungs: [expect.objectContaining({ to: "leader" })],
			}),
		]);
		expect(
			run.sent.filter((one) => one.includes("workflow_unmatched")),
		).toHaveLength(1);
	});

	it("「閉じて開き直す」: the agent is closed and taken off the task; the leader is told to start the next, the handover waiting on the task", async () => {
		const closed: string[] = [];
		const { run, starts } = setup(
			{},
			{
				closeAgent: (agentId) => {
					closed.push(agentId);
					closeIn(run, agentId);
					return Promise.resolve();
				},
			},
		);
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await nextMoment();
		await nextMoment();
		expect(closed).toEqual([WORKER]);
		// Pressed alone, DevHub's rule is all of it: the answer reaches no
		// leader (its own notice, start_member, says the task has no member).
		expect(run.logs.join("\n")).toContain(
			`!${String(limit!.number)}: 「${LIMIT_REOPEN}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
		);
		const task = run.store.task(a.id);
		expect(run.service.ledger.limitOf(a.id)).toBeUndefined();
		// DevHub starts nobody itself: the leader chooses the next profile.
		expect(starts.map((one) => one.taskId)).toEqual([a.id]);
		expect(task?.agents.map((one) => one.agentId)).not.toContain(WORKER);
		expect(task?.instruction).toEqual([
			expect.objectContaining({
				from: "devhub",
				text: expect.stringContaining("使用上限で止まったので閉じました"),
			}),
		]);
		// The stopped CLI stays at its limit until its reset.
		expect(run.service.stops.usageWaits()).toEqual([
			{ cli: "codex", until: resetsAt },
		]);
		run.later(1_000);
		await nextMoment();
		const told = noticesOf(run, a.id);
		expect(told.map((one) => one.kind)).toEqual(["start_member"]);
		expect(told[0]!.text).toContain("DevHub の知らせ");
		// Answered once: nothing happens twice.
		await expect(
			run.service.answers.give(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN),
		).rejects.toThrow();
		await nextMoment();
		expect(closed).toEqual([WORKER]);
		expect(starts).toHaveLength(1);
		// Past the reset, the CLI is usable again.
		run.pass(RESET_IN + 60_000);
		expect(run.service.stops.usageWaits()).toEqual([]);
	});

	/** Under another id. */
	const resumedAs = (
		run: ReturnType<typeof world>,
		taskId: TaskId,
	): AgentId => {
		const now = anAgentId("c0ffee00-0000-4000-8000-000000000000");
		run.agents.push(aWorldAgent(now, { name: "resumed" }));
		run.service.tasks.succeedTaskAgent(taskId, WORKER, now);
		closeIn(run, WORKER);
		return now;
	};

	it("「閉じて開き直す」 closes the member resumed since under another id, stopped still", async () => {
		const closed: string[] = [];
		const { run, starts } = setup(
			{},
			{
				closeAgent: (agentId) => {
					closed.push(agentId);
					closeIn(run, agentId);
					return Promise.resolve();
				},
			},
		);
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		const now = resumedAs(run, a.id);
		stopAtLimit(run, now, resetsAt);
		await run.service.answers.give(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await nextMoment();
		await nextMoment();
		expect(closed).toEqual([now]);
		expect(run.store.task(a.id)?.agents).toEqual([]);
		expect(run.service.ledger.limitOf(a.id)).toBeUndefined();
	});

	it("the member resumed under another id and at work ends the wait", async () => {
		const { run, starts } = setup();
		const { a } = await stoppedAtStart(run, starts);
		const now = resumedAs(run, a.id);
		expect(run.service.ledger.limits(a.id)).toMatchObject([
			{ marks: { agentId: now } },
		]);
		agentIn(run, now).status = "working";
		run.later(1_000);
		await nextMoment();
		expect(run.service.ledger.limitOf(a.id)).toBeUndefined();
	});

	it("a member closed while it waited, resumed under another id at the reset, is told to go on once", async () => {
		const NEXT = anAgentId("c0ffee00-0000-4000-8000-000000000000");
		const told: string[] = [];
		const { run, starts } = setup({
			worker: { status: "idle", sessionId: sessionId("s1") },
			resumeMember: ({ agentId, text }) => {
				told.push(text);
				run.agents.push(aWorldAgent(NEXT, { name: "resumed" }));
				run.service.tasks.succeedTaskAgent(a.id, agentId, NEXT);
				return Promise.resolve(NEXT);
			},
		});
		const { a } = await stoppedAtStart(run, starts);
		observeAll(run, [
			followed(WORKER, { name: "fix", sessionId: sessionId("s1") }),
		]);
		closeIn(run, WORKER);
		run.pass(RESET_IN + 60_000);
		await nextMoment();
		expect(told).toEqual([expect.stringContaining("上限のあとは続けて")]);
		expect(run.service.ledger.limitOf(a.id)).toBeUndefined();
		run.later(1_000);
		await nextMoment();
		expect(told).toHaveLength(1);
		expect(toldTo(run, NEXT)).toEqual([]);
	});

	it("「閉じて開き直す」 on a task closed while its agent was: nothing is left to do, and nothing breaks", async () => {
		let over: () => void = () => undefined;
		const { run, starts } = setup(
			{},
			{
				closeAgent: () =>
					new Promise<void>((resolve) => {
						over = resolve;
					}),
			},
		);
		const { a } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await nextMoment();
		run.store.close(a.id, { what: "外す" }, 0);
		over();
		await nextMoment();
		expect(run.logs.join("\n")).toContain("the task is closed too");
		expect(run.service.ledger.rows("start_failed")).toEqual([]);
	});

	it("「閉じて開き直す」 leaves no second notice: the stop of an agent being closed is not raised again", async () => {
		let finishClose: () => void = () => undefined;
		const { run, starts } = setup(
			{},
			{
				// The agent is stopping, its limit stop still standing, while a
				// pass runs; then it is gone.
				closeAgent: (agentId) => {
					const agent = agentIn(run, agentId);
					agent.close = "running";
					return new Promise<void>((resolve) => {
						finishClose = () => {
							closeIn(run, agentId);
							resolve();
						};
					});
				},
			},
		);
		const { a } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		const open = () =>
			usageLimits(run).filter((one) => one.answer === undefined);
		expect(open()).toEqual([]);
		finishClose();
		await nextMoment();
		await nextMoment();
		run.later(1_000);
		expect(open()).toEqual([]);
		expect(run.service.ledger.limitOf(a.id)).toBeUndefined();
	});

	it("「閉じて開き直す」 whose close fails keeps the wait: the member is still stopped, the leader told, and nothing is raised again", async () => {
		const { run, starts } = setup(
			{},
			{ closeAgent: () => Promise.reject(new Error("closing broke")) },
		);
		const { a, resetsAt } = await stoppedAtStart(run, starts);
		const [limit] = usageLimits(run);
		await run.service.answers.give(limit!.id, LIMIT_REOPEN, LIMIT_REOPEN);
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		expect(run.service.ledger.limitOf(a.id)).toMatchObject({
			marks: { agentId: WORKER },
			until: resetsAt,
		});
		expect(run.store.task(a.id)?.agents.map((one) => one.agentId)).toEqual([
			WORKER,
		]);
		expect(noticesOf(run, a.id).map((one) => one.kind)).toContain(
			"start_failed",
		);
		expect(usageLimits(run).filter((one) => one.answer === undefined)).toEqual(
			[],
		);
	});

	it("two members of one task both at a limit: a row for each stop, unchanged while both stand, and the task waits until the later reset, then each goes on", async () => {
		const { run, left } = setup();
		const a = run.service.tasks.newTask({ title: "上限で止まる" });
		run.store.bind(a.id, { agentId: OTHER, name: "b" }, run.clock.now());
		run.store.bind(a.id, { agentId: WORKER, name: "a" }, run.clock.now());
		const later = run.clock.now() + 2 * RESET_IN;
		stopAtLimit(run, OTHER, later, entryId("o1"));
		stopAtLimit(run, WORKER, run.clock.now() + RESET_IN);
		const rows = () => run.service.ledger.rows("usage_limit");
		const first = rows();
		expect(first.map((one) => one.marks)).toEqual([
			{ agentId: OTHER, cli: "codex", entry: "o1" },
			{ agentId: WORKER, cli: "codex", entry: "t1" },
		]);
		const raised = usageLimits(run).map((one) => one.id);
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(1_000);
			await nextMoment();
		}
		expect(rows()).toEqual(first);
		expect(usageLimits(run).map((one) => one.id)).toEqual(raised);
		expect(left.members).toEqual(new Set([WORKER, OTHER]));
		// One of them before the person at a time, the other after its answer.
		for (const _each of raised) {
			const [one, ...more] = usageLimits(run).filter(isPending);
			expect(more).toEqual([]);
			await run.service.answers.give(one!.id, LIMIT_WAIT, LIMIT_WAIT);
			await nextMoment();
			run.routerDone();
			run.later(1_000);
		}
		// The first reset alone does not end the task's wait.
		run.pass(RESET_IN + 60_000);
		await nextMoment();
		expect(
			run.to.filter((one) => one.agent === WORKER || one.agent === OTHER),
		).toEqual([]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "waiting",
			on: { kind: "usage", cli: "codex", resetsAt: later },
		});
		// The later one does: the task's member goes on, then the other.
		run.pass(RESET_IN);
		await nextMoment();
		atWork(run, WORKER);
		run.status(WORKER, "idle");
		await nextMoment();
		atWork(run, OTHER);
		run.pass(60_000);
		await nextMoment();
		expect(
			run.to
				.filter((one) => one.text.includes("上限のあとは続けて"))
				.map((one) => one.agent),
		).toEqual([WORKER, OTHER]);
		expect(rows()).toEqual([]);
	});

	it("waits across a restart of DevHub, and resumes its member at the reset", async () => {
		const dir = makeTempDir("usage-wait-");
		const first = setup({ store: TaskStore.load(dir).store });
		const { a, resetsAt } = await stoppedAtStart(first.run, first.starts);
		expect(usageLimits(first.run)).toHaveLength(1);
		first.run.store.flush();
		// A new DevHub: the member's conversation stands stopped as before.
		const second = setup({ store: TaskStore.load(dir).store });
		expect(second.run.service.ledger.limitOf(a.id)).toMatchObject({
			marks: { agentId: WORKER, cli: "codex" },
			until: resetsAt,
		});
		stopAtLimit(second.run, WORKER, resetsAt);
		second.run.later(1_000);
		expect(usageLimits(second.run)).toHaveLength(1);
		expect(second.run.service.states.all().get(a.id)?.kind).toBe("answer");
		expect(toldTo(second.run, WORKER)).toEqual([]);
		second.run.pass(RESET_IN + 60_000);
		await nextMoment();
		expect(toldTo(second.run, WORKER).map((one) => one.text)).toEqual([
			expect.stringContaining("上限のあとは続けて"),
		]);
		second.run.store.flush();
	});
});

describe("a member stopped by a failure stands as DevHub's bug report (docs/orchestrator.md, 「Stopped members」)", () => {
	const CLAUDE_SAID =
		"claude の応答: “OAuth token has expired”。このエージェントのマシンのターミナルで `claude auth login` (claude の中なら `/login`) を実行してサインインし、もう一度試してください。";
	/** For want of a sign-in, its Claude conversation. */
	const signOut = (run: ReturnType<typeof world>, id: AgentId) => {
		const agent = agentIn(run, id);
		agent.kind = "claude";
		agent.stop = { kind: "sign_in", reason: bothRead(CLAUDE_SAID) };
		run.status(id, "error");
	};
	/** Its CLI started again, signed in: at work on the turn it goes on with. */
	const signedIn = (run: ReturnType<typeof world>, id: AgentId) => {
		delete agentIn(run, id).stop;
		run.status(id, "working");
	};
	/** Reports standing for `id`'s stop, open or not. */
	const stops = (run: ReturnType<typeof world>, id = WORKER) =>
		run.service.troubles
			.all()
			.filter(
				(one) =>
					one.condition?.kind === "member_stopped" &&
					one.condition.marks === id,
			);
	const standing = (run: ReturnType<typeof world>, id = WORKER) =>
		stops(run, id).filter(troubleOpen);
	const setup = (ports: Partial<OrchestratorServicePorts> = {}) => {
		const starts: { taskId: TaskId; start: StartCommand }[] = [];
		const restarted: string[] = [];
		const run = world({
			maxRunning: 1,
			runStart: (taskId, start) => {
				starts.push({ taskId, start });
				return Promise.resolve("started");
			},
			ports: {
				retryAgent: (agentId) => {
					restarted.push(agentId);
					return Promise.resolve();
				},
				...ports,
			},
		});
		return { run, starts, restarted };
	};
	/**
	 * Task A, its start handed over, its agent come up and refused for want of a
	 * sign-in at once.
	 */
	const stoppedAtStart = async (
		run: ReturnType<typeof world>,
		starts: readonly { taskId: TaskId }[],
	) => {
		const a = run.service.tasks.newTask({ title: "サインインが切れる" });
		run.service.memberWords.runBackground(a.id, newAgent(a.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id]);
		run.service.tasks.bindTask(a.id, WORKER);
		signOut(run, WORKER);
		return { a };
	};

	it("is one blocking trouble on its task — the CLI, its words, how to sign in, the two buttons — no escalation, and the task holds no slot while it stands", async () => {
		const { run, starts } = setup();
		const b = run.service.tasks.newTask({ title: "次のタスク" });
		const { a } = await stoppedAtStart(run, starts);
		run.service.memberWords.runBackground(b.id, newAgent(b.number));
		run.later(1_000);
		await nextMoment();
		// The one slot is free: B starts while A waits on the person.
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id]);
		const raised = standing(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: a.id,
			condition: memberCondition("member_stopped", a.id, WORKER),
			origin: "devhub",
			blocking: true,
		});
		expect(raised[0]!.markdown).toContain("claude のサインインが切れた");
		expect(raised[0]!.markdown).toContain("claude auth login");
		expect(raised[0]!.markdown).toContain("OAuth token has expired");
		expect(troubleButtons(raised[0]!)).toEqual(["retry", "close"]);
		// No escalation of DevHub's stands for it: the stop is a trouble.
		expect(
			run.service.escalations.all().filter((one) => one.origin === "devhub"),
		).toEqual([]);
		// Nothing goes to the stopped member: it could take none.
		run.later(HANDOVER_MS);
		await nextMoment();
		expect(toldTo(run, WORKER)).toEqual([]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "answer",
		});
		// Read each pass, raised once while it stands.
		run.later(60_000);
		await nextMoment();
		expect(stops(run)).toHaveLength(1);
	});

	it("「再試行」: the member's CLI is started again on its session, the report closes, and the member goes on in a slot", async () => {
		const restarted: string[] = [];
		const made: { run?: ReturnType<typeof world> } = {};
		const { run, starts } = setup({
			// The new CLI, signed in, goes on with the refused turn.
			retryAgent: (agentId) => {
				restarted.push(agentId);
				signedIn(made.run!, agentId);
				return Promise.resolve();
			},
		});
		made.run = run;
		const { a } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await nextMoment();
		const [stop] = standing(run);
		run.service.troubles.handleTrouble(stop!.id, "retry");
		await nextMoment();
		expect(restarted).toEqual([WORKER]);
		run.routerDone();
		run.later(1_000);
		await nextMoment();
		expect(standing(run)).toEqual([]);
		expect(stops(run).map((one) => one.handled?.how)).toEqual(["retry"]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "processing",
		});
		// It holds the slot again: another start waits for it.
		const b = run.service.tasks.newTask({ title: "次のタスク" });
		run.service.memberWords.runBackground(b.id, newAgent(b.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id]);
	});

	it("「再試行」, while its CLI is being started again: nothing is sent to the member, its task holds no slot, and no second report stands", async () => {
		const made: { run?: ReturnType<typeof world>; up?: () => void } = {};
		const { run, starts } = setup({
			retryAgent: (agentId) =>
				new Promise((resolve) => {
					made.up = () => {
						signedIn(made.run!, agentId);
						resolve();
					};
				}),
		});
		made.run = run;
		const { a } = await stoppedAtStart(run, starts);
		run.later(HANDOVER_MS);
		await nextMoment();
		const [stop] = standing(run);
		run.service.troubles.handleTrouble(stop!.id, "retry");
		for (let pass = 0; pass < 3; pass += 1) {
			await nextMoment();
			run.later(1_000);
		}
		await nextMoment();
		expect(toldTo(run, WORKER)).toEqual([]);
		expect(standing(run)).toEqual([]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "waiting",
			on: { kind: "stopped" },
		});
		made.up!();
		await nextMoment();
		run.later(1_000);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "processing",
		});
	});

	it("the leader cannot resolve its report while it stands stopped, and is told that it closes by itself", async () => {
		const { run, starts } = setup();
		await stoppedAtStart(run, starts);
		run.later(HANDOVER_MS);
		await nextMoment();
		const [stop] = standing(run);
		const resolve = () =>
			run.service.troubles.answerTrouble(stop!.id, {
				by: { kind: "leader" },
				text: "進めてよい",
				reason: "動いている",
			});
		expect(resolve).toThrow(
			/その原因がまだ続いています。原因がなくなれば、この報告はひとりでに閉じます。/u,
		);
		expect(standing(run)).toHaveLength(1);
		delete agentIn(run, WORKER).stop;
		resolve();
		expect(run.service.troubles.trouble(stop!.id)?.handled?.how).toBe(
			"resolved",
		);
	});

	it("「再試行」 before the person signed in: the stop is read again and reported again, so the press is never swallowed", async () => {
		const { run, starts, restarted } = setup({
			retryAgent: (agentId) => {
				restarted.push(agentId);
				// Started again, refused again: still not signed in.
				return Promise.reject(
					new Error(
						"CLI が再び始まる前に会話が止まりました: codex is not signed in.",
					),
				);
			},
		});
		await stoppedAtStart(run, starts);
		run.later(1_000);
		await nextMoment();
		const [first] = standing(run);
		run.service.troubles.handleTrouble(first!.id, "retry");
		await nextMoment();
		run.routerDone();
		run.later(1_000);
		await nextMoment();
		expect(restarted).toEqual([WORKER]);
		const again = standing(run);
		expect(again).toHaveLength(1);
		expect(again[0]!.id).not.toBe(first!.id);
		expect(agentMarked(again[0]!.condition!)).toBe(WORKER);
	});

	it("「閉じる」 only closes it: nothing is restarted, and a stop still read is reported again by the next pass, the slot still free", async () => {
		const { run, starts, restarted } = setup();
		const { a } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await nextMoment();
		const [first] = standing(run);
		run.service.troubles.handleTrouble(first!.id, "close");
		run.later(1_000);
		await nextMoment();
		expect(restarted).toEqual([]);
		const again = standing(run);
		expect(again).toHaveLength(1);
		expect(again[0]!.id).not.toBe(first!.id);
		const b = run.service.tasks.newTask({ title: "次のタスク" });
		run.service.memberWords.runBackground(b.id, newAgent(b.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id]);
	});

	it("is closed by DevHub (over), telling no one, once the stop no longer reads: the CLI started again from the agent's own notice", async () => {
		const { run, starts, restarted } = setup();
		const { a } = await stoppedAtStart(run, starts);
		run.later(1_000);
		await nextMoment();
		const [stop] = standing(run);
		expect(stop).toBeDefined();
		signedIn(run, WORKER);
		run.later(1_000);
		await nextMoment();
		expect(standing(run)).toEqual([]);
		expect(stops(run).map((one) => one.handled?.how)).toEqual(["over"]);
		expect(restarted).toEqual([]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "processing",
		});
	});

	it("holds what stood on its task (back to its draft): shown again once the stop is over with the member idle, withdrawn when it runs again", async () => {
		const { run, starts } = setup();
		const { a } = await stoppedAtStart(run, starts);
		// The leader's question shown on A before its member stopped.
		signedIn(run, WORKER);
		run.status(WORKER, "idle");
		run.later(1_000);
		await nextMoment();
		const asked = run.raiseDraft({
			origin: "leader",
			kind: "question",
			taskId: a.id,
			title: "どちらの方式にするか",
			markdown: BODY,
		});
		// Shown once the leader's turn that raised it is over.
		run.routerDone();
		run.later(1_000);
		await nextMoment();
		expect(isPending(run.service.escalations.byId(asked.id)!)).toBe(true);
		signOut(run, WORKER);
		run.later(1_000);
		await nextMoment();
		expect(standing(run)).toHaveLength(1);
		expect(isHeld(run.service.escalations.byId(asked.id)!)).toBe(true);
		// The stop over with the member idle (signed in elsewhere, its CLI
		// not running yet): the held question is shown again, once the
		// report no longer stands.
		delete agentIn(run, WORKER).stop;
		run.status(WORKER, "idle");
		run.later(1_000);
		await nextMoment();
		expect(standing(run)).toEqual([]);
		run.later(1_000);
		await nextMoment();
		expect(isPending(run.service.escalations.byId(asked.id)!)).toBe(true);
		// Stopped again, then running again (「再試行」): what was held goes the
		// way of anything held when the member runs — withdrawn.
		signOut(run, WORKER);
		run.later(1_000);
		await nextMoment();
		expect(isHeld(run.service.escalations.byId(asked.id)!)).toBe(true);
		signedIn(run, WORKER);
		run.later(1_000);
		await nextMoment();
		expect(standing(run)).toEqual([]);
		expect(run.service.escalations.byId(asked.id)?.withdrawn?.note).toBe(
			RUNNING_NOTE,
		);
	});

	/**
	 * By the provider's or the CLI's failure (`failed`), or DevHub's own
	 * (`devhub`).
	 */
	const failOut = (
		run: ReturnType<typeof world>,
		id: AgentId,
		kind: "failed" | "devhub",
		detail: string,
		sending = false,
	) => {
		const agent = agentIn(run, id);
		agent.kind = "codex";
		agent.stop = { kind, reason: bothRead(detail) };
		if (sending) agent.sending = true;
		run.status(id, "error");
	};

	it("any other failure is the same stop: one report in the provider's words, no slot held, words queued for it not counted as work, nothing sent to it", async () => {
		const { run, starts, restarted } = setup();
		const a = run.service.tasks.newTask({ title: "ターンが失敗する" });
		run.service.memberWords.runBackground(a.id, newAgent(a.number));
		await nextMoment();
		run.service.tasks.bindTask(a.id, WORKER);
		// Words were queued for it as its turn failed: they cannot go.
		failOut(
			run,
			WORKER,
			"failed",
			"stream disconnected before completion",
			true,
		);
		run.later(1_000);
		await nextMoment();
		const raised = standing(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: a.id,
			condition: memberCondition("member_stopped", a.id, WORKER),
			origin: "devhub",
			blocking: true,
		});
		expect(raised[0]!.markdown).toContain(
			"stream disconnected before completion",
		);
		expect(raised[0]!.markdown).not.toContain("login");
		expect(run.service.board.wire().plan.run?.running ?? []).not.toContain(
			a.id,
		);
		// The slot is free: B starts while A waits on the person.
		const b = run.service.tasks.newTask({ title: "次のタスク" });
		run.service.memberWords.runBackground(b.id, newAgent(b.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id, b.id]);
		// The person's words are held, never written where they would wait for ever.
		run.to.length = 0;
		run.service.memberWords.instruct(a.id, "README も直して");
		run.later(HANDOVER_MS);
		await nextMoment();
		expect(toldTo(run, WORKER)).toEqual([]);
		expect(run.service.states.all().get(a.id)).toMatchObject({
			kind: "answer",
		});
		// 「再試行」: going again, the stop is over and the held words go.
		run.service.troubles.handleTrouble(raised[0]!.id, "retry");
		await nextMoment();
		expect(restarted).toEqual([WORKER]);
		signedIn(run, WORKER);
		agentIn(run, WORKER).sending = false;
		run.status(WORKER, "idle");
		run.later(1_000);
		await nextMoment();
		expect(standing(run)).toEqual([]);
		expect(
			toldTo(run, WORKER)
				.map((one) => one.text)
				.join("\n"),
		).toContain("README も直して");
	});

	it("the person's words for a member stopped by a failure wait on the task, the report before the person and nobody else told; they go once it is going again", async () => {
		const { run } = setup();
		const a = taskWithMember(run, { title: "失敗した相手への指示" });
		failOut(run, WORKER, "failed", "stream disconnected before completion");
		run.service.memberWords.instruct(a.id, "こちらを先に");
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			await nextMoment();
		}
		const said = () => toldTo(run, WORKER).map((one) => one.text);
		expect(standing(run)).toHaveLength(1);
		expect(run.service.states.all().get(a.id)?.kind).toBe("answer");
		expect(said()).toEqual([]);
		expect(run.of("task.notice")).toEqual([]);
		expect(run.store.task(a.id)?.instruction).toHaveLength(1);
		delete agentIn(run, WORKER).stop;
		run.status(WORKER, "idle");
		await nextMoment();
		expect(said()).toEqual([expect.stringContaining("こちらを先に")]);
		expect(run.store.task(a.id)?.instruction).toBeUndefined();
	});

	it("a failure that is DevHub's own (a line it could not read) is the same report, and stands again while it holds after 「閉じる」", async () => {
		const { run, starts } = setup();
		const a = run.service.tasks.newTask({ title: "DevHub が読めない" });
		run.service.memberWords.runBackground(a.id, newAgent(a.number));
		await nextMoment();
		expect(starts.map((one) => one.taskId)).toEqual([a.id]);
		run.service.tasks.bindTask(a.id, WORKER);
		failOut(run, WORKER, "devhub", "item.content: expected an array");
		run.later(1_000);
		await nextMoment();
		const reports = () =>
			run.service.troubles.all().filter((one) => one.taskId === a.id);
		expect(reports()).toHaveLength(1);
		expect(reports()[0]).toMatchObject({
			blocking: true,
			condition: memberCondition("member_stopped", a.id, WORKER),
		});
		expect(reports()[0]!.markdown).toContain("item.content: expected an array");
		// The slot is free, as for every stop.
		expect(run.service.board.wire().plan.run?.running ?? []).not.toContain(
			a.id,
		);
		// Closed while the failure holds: it stands again (level), once.
		run.service.troubles.handleTrouble(reports()[0]!.id, "close");
		run.later(60 * 60_000);
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		expect(reports().map((one) => troubleOpen(one))).toEqual([false, true]);
	});

	it("is a report like any other: anyone revises its words, and it cannot be moved off the task it stops", async () => {
		const { run, starts } = setup();
		await stoppedAtStart(run, starts);
		run.later(1_000);
		await nextMoment();
		const [stop] = standing(run);
		const revised = run.service.troubles.reviseTrouble(
			stop!.id,
			{ markdown: "サインインし直すまで待つ" },
			{ kind: "leader" },
		);
		expect(revised.markdown).toBe("サインインし直すまで待つ");
		expect(revised.revisions).toEqual([
			expect.objectContaining({
				by: { kind: "leader" },
				markdown: stop!.markdown,
			}),
		]);
		expect(() =>
			run.service.troubles.separateTrouble(stop!.id, {
				by: { kind: "person" },
			}),
		).toThrow();
	});
});
