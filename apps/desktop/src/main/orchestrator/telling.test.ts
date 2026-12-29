import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { troubleRef } from "../../model/raised.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { describe, expect, it } from "vitest";
import { injected } from "../../model/injectedTexts.js";
import { TaskStore } from "./taskStore.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import type { Task } from "../../model/tasks.js";
import {
	escalationState,
	isDraft,
	isPending,
} from "../../model/escalations.js";
import type { TurnWords } from "../../model/turns.js";
import { type Row, QUOTED_WORDS_CHARS } from "../../model/row.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	newAgent,
	observeAll,
	followed,
	noticesOf,
	troubleFor,
	forMemberOf,
	readBack,
	ORCH,
	WORKER,
	ISSUE_URL,
	world,
	issue,
	REC,
	BODY,
	REVIEW_BODY,
	nags,
	asks,
} from "./orchestratorWorld.testKit.js";

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	it("asks the leader for a member once, never while its turn runs; that turn over with the condition holding, the master's rung: a rule-raised blocking trouble on the task, over once a member is there", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("start_member");
		// Counted when the leader's turn on it is over, not before.
		expect(noticesOf(run, task.id)).toMatchObject([{ kind: "start_member" }]);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		expect(run.service.states.all().get(task.id)?.kind).toBe("checking");
		// The leader's turn on it runs: not asked again, nothing raised.
		run.status(ORCH, "working");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		const troubles = () => run.service.troubles.all().filter(troubleOpen);
		expect(troubles()).toEqual([]);
		// Its turn ends with no member started: the leader's rung told, once;
		// the event still holding, the next rung is the master's.
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)[0]!.rungs?.map((one) => one.to)).toEqual([
			"leader",
		]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(troubles()).toMatchObject([
			{
				origin: "devhub",
				blocking: true,
				taskId: task.id,
				condition: { kind: "start_member", subject: `task ${String(task.id)}` },
			},
		]);
		// Its task waits on the person.
		expect(
			tasksIn(run.service.board.wire(), "answer").map((one) => one.id),
		).toContain(task.id);
		// More turns: no second leader turn, no second report.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(1);
		expect(troubles()).toHaveLength(1);
		// A member bound: the condition is gone, never asked again, and the
		// report with it, with a line in its task's history.
		const [trouble] = troubles();
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(troubles()).toEqual([]);
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).pastTroubles,
		).toMatchObject([{ id: trouble!.id, how: "over" }]);
	});

	it("raises the master's rung when it is reached, not when the event was recorded: it stands through the hour, the leader not asked again; its task closed, it closes with it, no task made", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		const recorded = noticesOf(run, task.id)[0]!.at;
		const troubles = () => run.service.troubles.all().filter(troubleOpen);
		run.status(ORCH, "working");
		run.later(40 * 60_000);
		run.status(ORCH, "idle");
		const turned = run.clock.now();
		const [trouble] = troubles();
		expect(trouble?.at).toBe(turned);
		expect(trouble!.at).toBeGreaterThan(recorded);
		expect(asks(run, task.id)).toHaveLength(1);
		// No hour: it stands until handled.
		run.later(3 * 60 * 60_000);
		expect(troubles().map((one) => one.id)).toEqual([trouble!.id]);
		// Its rungs kept: the leader is not asked about it again.
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)[0]!.rungs?.map((one) => one.to)).toEqual([
			"leader",
		]);
		// Its task dropped: the report was about it alone.
		const { nextTask } = run.store.file;
		run.store.close(task.id, { how: "外す" }, run.clock.now());
		run.later(1_000);
		expect(troubles()).toEqual([]);
		expect(run.store.file.nextTask).toBe(nextTask);
	});

	it("says in its report that a card fits several steps of its workflow, naming them, never that it fits none, and what decides it", async () => {
		const run = world({
			workflows: {
				"acme/7": ["計画", "実装"].map((name) => ({
					name,
					work: "active" as const,
					when: [{ fact: "issue.state" as const, equals: "open" }],
				})),
			},
			items: [issue()],
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.service.observe();
		await nextMoment();
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).workflow,
		).toMatchObject({ reading: { kind: "ambiguous" } });
		for (let turn = 0; turn < 2; turn += 1) {
			run.status(ORCH, "working");
			await nextMoment();
			run.status(ORCH, "idle");
			await nextMoment();
		}
		const [trouble] = run.service.troubles.all().filter(troubleOpen);
		expect(trouble?.record).toContain("複数の工程に当てはまる (計画 / 実装)");
		expect(trouble?.record).toContain("GitHub で");
		expect(trouble?.record).not.toContain("どの工程にも当てはまらない");
	});

	describe("a notice is cleared only by its rule reading the condition false: kept, its rungs and its trouble, while off or not read", () => {
		/**
		 * A start_member notice of a task with a card, past the leader's rung
		 * and at the master's (DevHub's blocking trouble), and DevHub
		 * restarted on the store read back. `unbound`: its member bound and closed, no session to resume.
		 */
		const onBoard = async (unbound = false) => {
			const first = world({ items: [issue()] });
			const task = first.service.tasks.newTask({
				title: "API整理",
				issue: ISSUE_URL,
			});
			if (unbound) {
				first.service.tasks.bindTask(task.id, WORKER);
				first.agents.splice(
					first.agents.findIndex((one) => one.id === WORKER),
					1,
				);
			}
			first.service.observe();
			await nextMoment();
			for (let turn = 0; turn < 2; turn += 1) {
				first.status(ORCH, "working");
				await nextMoment();
				first.status(ORCH, "idle");
				await nextMoment();
			}
			const [row] = noticesOf(first, task.id);
			expect(row).toMatchObject({ kind: "start_member" });
			expect(row!.rungs?.map((one) => one.to)).toEqual(["leader"]);
			expect(troubleFor(first, row!)).toBeDefined();
			return { first, task, row: row!, id: troubleFor(first, row!)! };
		};
		const kept = (
			run: ReturnType<typeof world>,
			task: Task,
			row: Row,
			id: number,
		) => {
			expect(noticesOf(run, task.id)).toMatchObject([
				{ kind: "start_member", rungs: row.rungs },
			]);
			expect(troubleFor(run, row)).toBe(id);
			expect(asks(run, task.id)).toEqual([]);
		};

		it("off, then on", async () => {
			const { first, task, row, id } = await onBoard();
			await nextMoment();
			const run = world({
				store: readBack(first),
				items: [issue()],
				mode: "off",
			});
			await nextMoment();
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
			run.service.modes.setMode("full");
			await nextMoment();
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
		});

		it("its cards not read (before GitHub's first complete pass), then read", async () => {
			const { first, task, row, id } = await onBoard();
			await nextMoment();
			const run = world({ store: readBack(first) });
			await nextMoment();
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			expect(
				run.service.board.taskWire(run.store.task(task.id)!).cardsHold,
			).toBe("カード未読");
			kept(run, task, row, id);
			run.invariant.items = [issue()];
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
		});

		it("its member not read (a launch, before the sessions are), then read", async () => {
			const { first, task, row, id } = await onBoard(true);
			await nextMoment();
			let read = false;
			const run = world({
				store: readBack(first),
				items: [issue()],
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
			read = true;
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
		});

		it("a launch: off, its cards and its member not read, all at once; then read, then on", async () => {
			const { first, task, row, id } = await onBoard(true);
			await nextMoment();
			let read = false;
			const run = world({
				store: readBack(first),
				mode: "off",
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
			read = true;
			run.invariant.items = [issue()];
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
			run.service.modes.setMode("full");
			await nextMoment();
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			kept(run, task, row, id);
		});

		it("read false once it is read: the notice cleared, its trouble over with it", async () => {
			const { first, task, row, id } = await onBoard(true);
			await nextMoment();
			let read = false;
			const run = world({
				store: readBack(first),
				items: [issue()],
				sessionsRead: () => read,
			});
			run.agents.splice(
				run.agents.findIndex((one) => one.id === WORKER),
				1,
			);
			run.later(61_000);
			await nextMoment();
			kept(run, task, row, id);
			// The member was open all along: it is read so once the sessions are.
			run.agents.push({ ...run.agents[0]!, id: WORKER, name: "agent a1" });
			read = true;
			run.later(61_000);
			await nextMoment();
			expect(noticesOf(run, task.id)).toEqual([]);
			expect(run.service.troubles.trouble(id)?.handled?.how).toBe("over");
		});

		it("a row whose leader's turn never ended is not said while it is not read: said once it is", async () => {
			const first = world({ items: [issue()] });
			const task = first.service.tasks.newTask({
				title: "API整理",
				issue: ISSUE_URL,
			});
			first.service.observe();
			await nextMoment();
			expect(asks(first, task.id)).toHaveLength(1);
			// DevHub restarted before the leader's turn on it was over: not counted.
			expect(noticesOf(first, task.id)).toMatchObject([
				{ kind: "start_member" },
			]);
			expect(noticesOf(first, task.id)[0]!.rungs).toBeUndefined();
			const run = world({ store: readBack(first) });
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			expect(asks(run, task.id)).toEqual([]);
			expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
			run.invariant.items = [issue()];
			run.later(61_000);
			await nextMoment();
			expect(asks(run, task.id)).toHaveLength(1);
			expect(asks(run, task.id)[0]).toContain("start_member");
		});

		it("the invariant's (wait_unrecorded) before GitHub's first complete pass, then after", async () => {
			const blocked = issue({
				boards: [{ ref: "acme/7", lane: "Blocked" }],
			});
			const first = world({ items: [blocked], blockingLanes: ["Blocked"] });
			const task = first.service.tasks.newTask({
				title: "B",
				issue: ISSUE_URL,
			});
			first.later(61_000);
			await nextMoment();
			// One event in flight: the first goes to the leader, then to the
			// master — a blocking trouble, and nothing more is told about
			// the task until the person handles it (start_member waits).
			for (let turn = 0; turn < 4; turn += 1) {
				first.status(ORCH, "working");
				await nextMoment();
				first.status(ORCH, "idle");
				await nextMoment();
			}
			const key = (on: ReturnType<typeof world>) =>
				noticesOf(on, task.id).map((one) => ({
					kind: one.kind,
					rungs: one.rungs?.map((rung) => rung.to),
					trouble: troubleFor(on, one),
				}));
			const rows = key(first);
			expect(rows.map((one) => [one.kind, one.rungs])).toEqual([
				["wait_unrecorded", ["leader"]],
				["start_member", undefined],
			]);
			expect(asks(first, task.id)).toHaveLength(1);
			const run = world({ store: readBack(first), blockingLanes: ["Blocked"] });
			const same = () => {
				expect(key(run)).toEqual(rows);
				expect(rows[0]!.trouble).toBeDefined();
				expect(rows[1]!.trouble).toBeUndefined();
				expect(asks(run, task.id)).toEqual([]);
			};
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			same();
			// Read: both still hold (the wait unrecorded, no member); the report
			// stands until handled.
			run.invariant.items = [blocked];
			for (let pass = 0; pass < 3; pass += 1) {
				run.later(61_000);
				await nextMoment();
			}
			same();
			expect(run.service.troubles.trouble(rows[0]!.trouble!)).toMatchObject({
				origin: "devhub",
				blocking: true,
				condition: { kind: "wait_unrecorded" },
			});
		});

		it("in direct talk: kept, not said, no trouble raised", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await nextMoment();
			const row = () =>
				forMemberOf(run, task.id).filter((one) => one.kind === "no_progress");
			// Told to its member; its turn on it over, nothing moved: the
			// leader's audit.
			expect(row()[0]!.rungs?.map((one) => one.to)).toEqual(["member"]);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await nextMoment();
			expect(asks(run, task.id)).toHaveLength(1);
			expect(asks(run, task.id)[0]).toContain("[member_ignored]");
			expect(asks(run, task.id)[0]).toContain("止まっています");
			// The person talks with the member while the leader's turn runs.
			run.status(ORCH, "working");
			run.service.directTalk.setDirectTalk(WORKER, true);
			run.status(ORCH, "idle");
			expect(row()[0]!.rungs?.map((one) => one.to)).toEqual([
				"member",
				"leader",
			]);
			// At the master's rung: not raised while they talk.
			for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
			expect(asks(run, task.id)).toHaveLength(1);
			expect(row()[0]!.rungs).toHaveLength(2);
			expect(troubleFor(run, row()[0]!)).toBeUndefined();
			expect(run.service.troubles.all()).toEqual([]);
		});
	});

	it("never asks for a member again while a start of it is on its way (the sim's F2: a second member for one task)", async () => {
		let finish: ((reply: string) => void) | undefined;
		const run = world({
			runStart: () =>
				new Promise<string>((resolve) => {
					finish = resolve;
				}),
		});
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The leader's turn starts one; the start waits (the trust sheet,
		// a slot): its turn ends before the agent is there.
		run.status(ORCH, "working");
		run.service.memberWords.runBackground(task.id, newAgent(task.id));
		run.status(ORCH, "idle");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(noticesOf(run, task.id)).toEqual([]);
		// A second start while it is on its way is refused.
		expect(() =>
			run.service.memberWords.runBackground(task.id, newAgent(task.id)),
		).toThrow(/にはもう始めているもの/u);
		// It came up and is bound: still no ask.
		run.service.tasks.bindTask(task.id, WORKER);
		finish!("started");
		await loopTurn();
		run.status(WORKER, "working");
		expect(asks(run, task.id)).toHaveLength(1);
	});

	it("no_progress climbs its ladder once a rung: the member, then the leader's audit, then a rule-raised blocking trouble; a move is a new event", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "止まる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		await loopTurn();
		const row = () =>
			forMemberOf(run, task.id).find((one) => one.kind === "no_progress");
		expect(row()!.rungs?.map((one) => one.to)).toEqual(["member"]);
		// Its turn on it ends, nothing changed: not told to the member again,
		// the leader's audit (counted when that turn is over).
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		expect(run.service.escalations.all()).toEqual([]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		expect(run.service.states.all().get(task.id)?.kind).toBe("checking");
		// While the leader's turn runs: nothing more.
		run.status(ORCH, "working");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		expect(asks(run, task.id)).toHaveLength(1);
		// Its turn ends with nothing moved: never a second audit — the
		// master's rung, a blocking trouble raised by the rule.
		run.status(ORCH, "idle");
		await nextMoment();
		expect(row()!.rungs?.map((one) => one.to)).toEqual(["member", "leader"]);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(nags(run)).toHaveLength(1);
		const troubles = () => run.service.troubles.all().filter(troubleOpen);
		expect(troubles()).toMatchObject([
			{
				origin: "devhub",
				blocking: true,
				taskId: task.id,
				condition: { kind: "no_progress" },
			},
		]);
		// Handled by 「再試行」 with the task moved (the leader set the
		// member going): the old event is gone, the new stop is told to the
		// member afresh.
		run.service.troubles.handleTrouble(troubles()[0]!.id, "retry");
		await nextMoment();
		run.service.memberWords.instructMember(task.id, "続けて");
		await loopTurn();
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await loopTurn();
		expect(troubles()).toEqual([]);
		expect(nags(run)).toHaveLength(2);
		expect(row()!.rungs?.map((one) => one.to)).toEqual(["member"]);
	});

	it("the ladder run out, its report carries the member's and the leader's last words, as theirs: each the end of the turn that took what it was told; a long one cut, whole at the end", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "止まる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		await loopTurn();
		// The member's turn on its notification: its words, the last of them.
		run.status(WORKER, "working");
		await nextMoment();
		run.conversation(WORKER).say("見ています");
		run
			.conversation(WORKER)
			.say("CI の権限が足りないので進めない。\nリーダーに聞きたい。");
		run.status(WORKER, "idle");
		await nextMoment();
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		// The leader's turn on the audit: long words.
		const long = `原因はわからない。${"調査中。".repeat(700)}`;
		run.status(ORCH, "working");
		await nextMoment();
		run.conversation(ORCH).say(long);
		run.status(ORCH, "idle");
		await nextMoment();
		const [trouble] = run.service.troubles.all().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "devhub",
			condition: { kind: "no_progress" },
		});
		await loopTurn();
		const record = run.service.troubles
			.all()
			.find((one) => one.id === trouble!.id)!.record!;
		const section = record.slice(record.indexOf("## 最後のセリフ"));
		expect(section).toMatch(
			/### メンバー \[[^\]]+\]\(devhub:agent\/[^)]+\)（[^）]+ に伝えた）\n\n> CI の権限が足りないので進めない。\n> リーダーに聞きたい。\n/u,
		);
		// Quoted as its last words: the end of that turn alone. Its earlier
		// words are in its account (what it did since it was told).
		expect(section).not.toContain("> 見ています");
		expect(section).toContain("[assistant] 見ています");
		expect(section).toContain(
			`> ${long.slice(0, QUOTED_WORDS_CHARS)}\n\n(ここまで ${String(QUOTED_WORDS_CHARS)} 字。全 ${String(long.length)} 字は末尾の「全文」に)`,
		);
		expect(section).toContain(`## 全文\n\n### リーダー`);
		expect(section.endsWith(`> ${long}`)).toBe(true);
	});

	it("the ladder run out, its report carries what each agent did after it was told, up to the raise: the member's turn, what the leader then did about it (its calls and words), and what the member did on the leader's words", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "止まる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		await loopTurn();
		// The member's turn on its notification: nothing that settles it.
		run.status(WORKER, "working");
		await nextMoment();
		run.conversation(WORKER).say("待っています");
		run.status(WORKER, "idle");
		await nextMoment();
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		// The leader's turn on the audit: it looks, writes to the member,
		// and ends — the event still stands.
		run.status(ORCH, "working");
		await nextMoment();
		run.conversation(ORCH).act(`devhub --tell agent read ${WORKER}`);
		run.conversation(ORCH).say("メンバーは CI の結果を待っている。");
		run
			.conversation(ORCH)
			.act(`devhub --tell agent send ${WORKER} --text 進めて`);
		// The leader's words reach the member's conversation, and the
		// member answers them: after the turn that took the notification.
		run.conversation(WORKER).write("リーダーより: 進めて");
		run.conversation(WORKER).status("working");
		run.conversation(WORKER).say("権限がないので進められません");
		run.conversation(ORCH).say("メンバーに進めるよう伝えた。");
		run.status(ORCH, "idle");
		await nextMoment();
		const [trouble] = run.service.troubles.all().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "devhub",
			condition: { kind: "no_progress" },
		});
		await loopTurn();
		const record = run.service.troubles
			.all()
			.find((one) => one.id === trouble!.id)!.record!;
		const section = record.slice(record.indexOf("## 最後のセリフ"));
		const [, member, leader] = section.split(/^### /mu);
		expect(member).toMatch(/^メンバー /u);
		expect(leader).toMatch(/^リーダー（/u);
		// The leader's part: what it did after it was asked, in order.
		expect(leader).toContain("> メンバーに進めるよう伝えた。");
		expect(leader).toContain("伝えてからしたこと");
		expect(leader).toContain(
			[
				`[tool] devhub --tell agent read ${WORKER} (succeeded)`,
				"[assistant] メンバーは CI の結果を待っている。",
				`[tool] devhub --tell agent send ${WORKER} --text 進めて (succeeded)`,
				"[assistant] メンバーに進めるよう伝えた。",
			].join("\n"),
		);
		// The member's part runs past the turn that took the notification,
		// to the raise: the leader's words to it, and its answer.
		expect(member).toContain("> 待っています");
		expect(member).toContain(
			[
				"[assistant] 待っています",
				"[user] リーダーより: 進めて",
				"[assistant] 権限がないので進められません",
			].join("\n"),
		);
	});

	it("the ladder run out with a member that said nothing and a leader fork whose words were kept when its turn ended: each said as it is", async () => {
		const started: AgentId[] = [];
		const ends = new Map<string, (summary: string | undefined) => void>();
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
				start: () => {
					const id = anAgentId(`f${String(started.length)}${"0".repeat(30)}`);
					started.push(id);
					run.agents.push({
						id,
						name: "fork",
						workspaceId: aWorkspaceId("w"),
						status: "idle",
						close: "idle",
						presentation: "gui",
						// Its first response is in at once: the forks after it
						// need not wait for it (`ForkPool`, one first).
						cacheWrittenAt: run.clock.now(),
					});
					return Promise.resolve(id);
				},
				finished: (id) =>
					new Promise((resolve) => {
						ends.set(id, (summary) => {
							resolve({
								over: true,
								text: summary,
								// Its account, read with its words when its turn
								// is read over (`forkTurnOf`).
								did: `[tool] devhub --tell agent read ${WORKER} (succeeded)\n[assistant] ${summary ?? ""}`,
							});
						});
					}),
				close: (id) => {
					run.agents.splice(
						run.agents.findIndex((one) => one.id === id),
						1,
					);
				},
			},
		});
		const lastWords = async (kind: string, end: () => Promise<void>) => {
			const task = run.service.tasks.newTask({ title: kind });
			run.service.tasks.bindTask(task.id, WORKER);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await loopTurn();
			await end();
			const trouble = run.service.troubles
				.all()
				.find((one) => troubleOpen(one) && one.taskId === task.id);
			expect(trouble, kind).toBeDefined();
			const record = trouble!.record!;
			return record.slice(record.indexOf("## 最後のセリフ"));
		};
		// The member's turn ends saying nothing; the leader's fork says its
		// words, and closes: they are the rung's, kept when its turn ended.
		const silent = await lastWords("silent", async () => {
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			await loopTurn();
			const fork = started.at(-1)!;
			run.status(fork, "working");
			run.status(fork, "idle");
			ends.get(fork)!("手が回らないのでマスターに任せる");
			await loopTurn();
			// The next pass reads it over: the master's rung.
			run.service.observe();
			await loopTurn();
		});
		expect(silent).toMatch(
			/### メンバー [^\n]+\n\n（何も言わずにターンを終えた）/u,
		);
		expect(silent).toMatch(
			// The fork is closed and has no name any more: its role alone,
			// never its id.
			/### リーダー（[^\n]+ に伝えた）\n\n> 手が回らないのでマスターに任せる/u,
		);
		expect(run.agents.some((one) => one.id === started.at(-1))).toBe(false);
		// What the fork did is kept with its words: its conversation is
		// closed by the raise, and the report still carries it (devhub#253).
		expect(silent.slice(silent.indexOf("### リーダー"))).toContain(
			`伝えてからしたこと（伝えた後に受けた語・発言・実行した操作。この報告を上げた時点まで）:\n\n\`\`\`text\n[tool] devhub --tell agent read ${WORKER} (succeeded)\n[assistant] 手が回らないのでマスターに任せる\n\`\`\``,
		);
	});

	it("the ladder run out, the words are read before the report is raised: none raised while they are read; DevHub restarting meanwhile, the next pass reads them again and raises it with them", async () => {
		/** The reads asked, each until the test answers it. */
		const reads: {
			agentId: AgentId;
			answer: (words: TurnWords | "gone") => void;
		}[] = [];
		const lastWords = (agentId: AgentId) =>
			new Promise<TurnWords | "gone">((resolve) => {
				reads.push({ agentId, answer: resolve });
			});
		const run = world({ ports: { lastWords } });
		const task = run.service.tasks.newTask({ title: "止まる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await loopTurn();
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		// At the master's rung: its words are being read, nothing raised.
		expect(reads.map((one) => one.agentId)).toEqual([WORKER, ORCH]);
		expect(run.service.troubles.all()).toEqual([]);
		run.later(61_000);
		await nextMoment();
		expect(reads).toHaveLength(2);
		// DevHub restarts before they come back: the reads go with it.
		const again = world({
			store: readBack(run),
			start: run.clock.now(),
			ports: { lastWords },
		});
		again.service.observe();
		await nextMoment();
		expect(reads).toHaveLength(4);
		reads[0]!.answer({ over: true, text: "古い読み" });
		reads[1]!.answer("gone");
		await loopTurn();
		expect(again.service.troubles.all()).toEqual([]);
		reads[2]!.answer({ over: true, text: "手が止まっている理由はわからない" });
		reads[3]!.answer({ over: false, text: undefined });
		await loopTurn();
		const [trouble] = again.service.troubles.all().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "devhub",
			condition: { kind: "no_progress" },
		});
		expect(trouble!.record).toContain("> 手が止まっている理由はわからない");
		expect(trouble!.record).toContain(
			"（伝えた語を受けたターンが終わっていない: 取っていないか、まだ動いている）",
		);
		expect(trouble!.record).not.toContain("古い読み");
		expect(again.service.troubles.all()).toHaveLength(1);
	});

	describe("a trouble the rule raised stands under one number: nothing more is told about its task until the person handles it", () => {
		/** The task's rule-raised troubles open, as the person sees them. */
		const raisedOn = (run: ReturnType<typeof world>, kind: string) =>
			run.service.troubles
				.all()
				.filter((one) => troubleOpen(one) && one.condition?.kind === kind);
		/** N more passes, the leader idle: nothing new for anyone. */
		const passes = (
			run: ReturnType<typeof world>,
			task: TaskId,
			kind: string,
		) => {
			const [report] = raisedOn(run, kind);
			expect(report, kind).toBeDefined();
			const turns = asks(run, task).length;
			const told = run.to.length;
			for (let i = 0; i < 8; i += 1) {
				run.later(61_000);
				run.service.observe();
				expect(
					raisedOn(run, kind).map((one) => one.id),
					`pass ${String(i)}`,
				).toEqual([report!.id]);
			}
			expect(run.service.troubles.all()).toHaveLength(1);
			expect(asks(run, task)).toHaveLength(turns);
			expect(run.to).toHaveLength(told);
		};
		/** Task `id`'s member told, its turn and the leader's ending with nothing moved. */
		const toTheMaster = async (run: ReturnType<typeof world>) => {
			await loopTurn();
			for (const id of [WORKER, WORKER, ORCH]) {
				run.status(id, "working");
				await loopTurn();
				run.status(id, "idle");
				await loopTurn();
			}
		};

		it("no_progress", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			await toTheMaster(run);
			await nextMoment();
			expect(asks(run, task.id)).toHaveLength(1);
			passes(run, task.id, "no_progress");
			await nextMoment();
			expect(nags(run)).toHaveLength(1);
		});

		it("over once its member is at work again: its card reads 処理中; the turn moving nothing, the event is told from its first responder, not raised at once", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			await toTheMaster(run);
			await nextMoment();
			const [report] = raisedOn(run, "no_progress");
			expect(report).toBeDefined();
			run.status(WORKER, "working");
			await loopTurn();
			expect(run.service.troubles.trouble(report!.id)?.handled?.how).toBe(
				"over",
			);
			expect(run.service.states.all().get(task.id)?.kind).toBe("processing");
			run.status(WORKER, "idle");
			await loopTurn();
			await nextMoment();
			expect(raisedOn(run, "no_progress")).toEqual([]);
			expect(nags(run)).toHaveLength(2);
			expect(asks(run, task.id)).toHaveLength(1);
		});

		it("handled by 「再試行」: closed at once, nothing for the leader; the event, standing still, is told again from its first responder", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			await toTheMaster(run);
			await nextMoment();
			const [report] = raisedOn(run, "no_progress");
			const sent = run.sent.length;
			run.service.troubles.handleTrouble(report!.id, "retry");
			await nextMoment();
			expect(run.service.troubles.trouble(report!.id)?.handled?.how).toBe(
				"retry",
			);
			// At once, not at the next sweep: the task never reads 放置 for it.
			await loopTurn();
			// No leader turn of the master's: the member's rung again, as new.
			expect(
				run.sent
					.slice(sent)
					.filter((one) => one.startsWith(`[task.notice] %${String(task.id)}`)),
			).toEqual([]);
			expect(nags(run)).toHaveLength(2);
			expect(raisedOn(run, "no_progress")).toEqual([]);
		});

		it("an agent's report's 「再試行」 closes it and asks its task to try again; one report stands on a task at a time", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			await toTheMaster(run);
			await nextMoment();
			const [report] = raisedOn(run, "no_progress");
			const agents = run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "devhub が読めない",
				markdown: "devhub が読めない",
				origin: "member",
				raisedBy: WORKER,
			});
			await nextMoment();
			// One report stands on a task at a time (the oldest); the later
			// waits, and stands once the one before it is handled.
			const standing = () =>
				run.service.board
					.taskWire(run.store.task(task.id)!)
					.troubles?.map((one) => one.id);
			expect(standing()).toEqual([report!.id]);
			run.service.troubles.handleTrouble(report!.id, "close");
			await nextMoment();
			expect(standing()).toEqual([agents.id]);
			const said = () =>
				[...run.to.map((one) => one.text), ...run.sent].join("\n");
			expect(said()).not.toContain("もう一度試してください");
			run.service.troubles.handleTrouble(agents.id, "retry");
			await nextMoment();
			run.later(1_000);
			await loopTurn();
			expect(troubleOpen(run.service.troubles.trouble(agents.id)!)).toBe(false);
			expect(said()).toContain(
				`${troubleRef(agents.id)}「devhub が読めない」にマスターが「再試行」を押した`,
			);
		});

		it("closed (「閉じる」): as if it had never been raised: no agent turn, no profile run, nothing kept on the ledger; the task no longer held, and its event, still standing, nudged again from its first responder as the usual flow nudges", async () => {
			const summarized: string[] = [];
			const run = world({
				summarize: (prompt: string) => {
					summarized.push(prompt);
					return Promise.resolve("x");
				},
			});
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			await toTheMaster(run);
			await nextMoment();
			const [report] = raisedOn(run, "no_progress");
			expect(report?.blocking).toBe(true);
			expect(nags(run)).toHaveLength(1);
			const sent = run.sent.length;
			const to = run.to.length;
			run.service.troubles.handleTrouble(report!.id, "close");
			await nextMoment();
			expect(run.service.troubles.trouble(report!.id)?.handled?.how).toBe(
				"close",
			);
			// Handled in main: nobody is told of a report that, closed, was
			// never raised; what still stands is nudged at once, its member's
			// rung first.
			expect(run.to.slice(to).map((one) => one.agent)).toEqual([WORKER]);
			expect(nags(run)).toHaveLength(2);
			// The ladder that climbed to it is not kept: no rung of the
			// master's, none of the rungs before it.
			expect(
				run.store
					.rows()
					.filter((one) => one.kind === "no_progress")
					.map((one) => (one.rungs ?? []).map((rung) => rung.to)),
			).toEqual([["member"]]);
			// No longer held: the task is not waiting on the master.
			expect(
				run.service.board.taskWire(run.store.task(task.id)!).troubles,
			).toBeUndefined();
			// The usual flow: the member's rung again, as a new event; no
			// leader turn of the master's.
			expect(
				run.sent
					.slice(sent)
					.filter((one) => one.startsWith(`[task.notice] %${String(task.id)}`)),
			).toEqual([]);
			expect(raisedOn(run, "no_progress")).toEqual([]);
			expect(summarized).toEqual([]);
		});

		it("closed quietly, a separate report's task of its own closes as when handled, with no agent turn", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "続ける" });
			run.service.tasks.bindTask(task.id, WORKER);
			const report = run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking: false,
				title: "遅い",
				markdown: "遅い",
				origin: "member",
				raisedBy: WORKER,
			});
			const own = report.taskId;
			expect(run.store.task(own)?.tracking).toBe(true);
			const sent = run.sent.length;
			const to = run.to.length;
			run.service.troubles.handleTrouble(report.id, "close");
			run.service.observe();
			await loopTurn();
			// Closed and gone, as a handled report's task goes.
			expect(run.store.task(own)).toBeUndefined();
			// Nothing about it for any agent (the task it came from goes on
			// with its own life meanwhile).
			const about = (text: string) =>
				text.includes(`%${String(own)}`) ||
				text.includes(`trouble ${String(report.id)}`) ||
				text.includes("遅い");
			expect(run.sent.slice(sent).filter(about)).toEqual([]);
			expect(run.to.slice(to).filter((one) => about(one.text))).toEqual([]);
		});

		it("the master's words on a task its blocking report holds go by the task's own bar to its member at once; the report is over once it works on them", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			await toTheMaster(run);
			await nextMoment();
			const [report] = raisedOn(run, "no_progress");
			const sent = run.sent.length;
			run.service.memberWords.instruct(task.id, "キャッシュを消してもう一度");
			await loopTurn();
			const carried = run.to.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("キャッシュを消してもう一度"),
			);
			expect(carried).toHaveLength(1);
			// The master's words: shown in the member's pane as the master's,
			// not as DevHub's own.
			expect(carried[0]!.origin).toBe("person-words");
			// Nothing for a leader turn about the report: the main leader's copy
			// of an instruction is all.
			expect(
				run.sent
					.slice(sent)
					.filter((one) => one.startsWith(`[task.notice] %${String(task.id)}`)),
			).toEqual([]);
			run.status(WORKER, "working");
			await nextMoment();
			run.status(WORKER, "idle");
			await loopTurn();
			expect(run.service.troubles.trouble(report!.id)?.handled?.how).toBe(
				"over",
			);
			expect(raisedOn(run, "no_progress")).toEqual([]);
		});

		it("the master's words on a task with no member that its blocking report holds go by the task's own bar to whoever receives them — the leader, at once; the report stands", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "誰もいない" });
			run.service.observe();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const [report] = raisedOn(run, "start_member");
			expect(report).toBeDefined();
			const wire = () => run.service.board.taskWire(run.store.task(task.id)!);
			expect(wire().instructTo).toBe("leader");
			expect(wire().troubles?.map((one) => one.id)).toEqual([report!.id]);
			run.service.memberWords.instruct(task.id, "メンバーを立てて");
			const carried = run.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text ===
						`${injected("instruction_leader", { TASK: String(task.id), TITLE: task.title })}\nメンバーを立てて`,
			);
			expect(carried).toHaveLength(1);
			// The master's words: shown in the leader's pane, never hidden by
			// the band as DevHub's own.
			expect(carried[0]!.origin).toBe("person-words");
			run.routerDone();
			run.service.observe();
			expect(troubleOpen(run.service.troubles.trouble(report!.id)!)).toBe(true);
		});

		it("start_member, nothing to deliver", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "誰もいない" });
			run.service.observe();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(asks(run, task.id)).toHaveLength(1);
			passes(run, task.id, "start_member");
		});

		it("start_member handled by 「再試行」 gives it to the leader again at once, still holding; the turn over, still holding, the master's again under a new number", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "誰もいない" });
			run.service.observe();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const [report] = raisedOn(run, "start_member");
			expect(report).toBeDefined();
			const before = asks(run, task.id).length;
			run.service.troubles.handleTrouble(report!.id, "retry");
			run.service.observe();
			expect(asks(run, task.id)).toHaveLength(before + 1);
			expect(raisedOn(run, "start_member")).toEqual([]);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			const [again] = raisedOn(run, "start_member");
			expect(again?.id).toBeGreaterThan(report!.id);
			expect(asks(run, task.id)).toHaveLength(before + 1);
		});
	});

	it("no audit before the member's turn on its no_progress, however the rounds around the send read it (F10)", async () => {
		// The agents' round as it runs a send: the nag queued (`sending`),
		// then sent — taken while the model still says it is queued — and
		// reported, each step a projection, the clock moving as the rounds
		// do (300 ms). `after` is what the round that sent reports: the
		// status it read before the send, or the working the next reading
		// has. Read wrong, a member was stalled 0.3 s after the nag.
		for (const after of ["idle", "working"] as const) {
			let take: ((took: boolean) => void) | undefined;
			const run = world({
				taken: (agent) =>
					agent === WORKER
						? new Promise<boolean>((resolve) => {
								take = resolve;
							})
						: undefined,
			});
			const worker = run.agents.find((one) => one.id === WORKER)!;
			// `read`: the round read the conversation now; false, it reports
			// what it read before its send (the round that sent).
			const round = (status: AgentStatus, sending: boolean, read = true) => {
				const before = worker.written;
				run.setStatus(WORKER, status);
				if (!read) (worker as { written?: number }).written = before;
				(worker as { sending?: boolean }).sending = sending;
				run.clock.jump(300);
				run.service.observe();
			};
			const task = run.service.tasks.newTask({ title: "止まる" });
			run.service.tasks.bindTask(task.id, WORKER);
			run.status(WORKER, "working");
			await nextMoment();
			run.status(WORKER, "idle");
			await nextMoment();
			expect(nags(run)).toHaveLength(1);
			// Queued: the next round sends it.
			round("idle", true);
			await nextMoment();
			take!(true);
			await loopTurn();
			round(after, false, false);
			await loopTurn();
			// Its words queued were the nag itself, not a turn on it; the
			// round that sent read its facts before the write: held.
			expect(asks(run, task.id)).toEqual([]);
			// The member at it.
			round("working", false);
			await loopTurn();
			expect(noticesOf(run, task.id)).toEqual([]);
			expect(asks(run, task.id)).toEqual([]);
			// Its turn on it ends with nothing changed: the leader's audit now.
			round("idle", false);
			await loopTurn();
			expect(asks(run, task.id)).toHaveLength(1);
			expect(asks(run, task.id)[0]).toContain("[member_ignored]");
		}
	});

	it("a member whose turn on DevHub's words ends on a draft, read back by one idle reading, is not nagged: its draft is shown in that pass, never stalled (F-c)", async () => {
		// A turn that ends before any reading sees it at work (the puppet's
		// scripted member, a model's quick `task done`): the reading that
		// reads the nag back reads it idle, with its draft written.
		const run = world({ drafts: true });
		const task = run.service.tasks.newTask({ title: "仕上げ" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		await loopTurn();
		const done = await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const id = done.escalation!.id;
		run.status(WORKER, "idle");
		await loopTurn();
		// Shown in the pass that read the turn over: on the board.
		expect(escalationState(run.service.escalations.byId(id)!)).toBe("open");
		expect(nags(run)).toHaveLength(1);
		// Its turn answers nothing more: the task waits on the person.
		for (let i = 0; i < 4; i += 1) {
			run.later(61_000);
			await loopTurn();
		}
		expect(nags(run)).toHaveLength(1);
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(asks(run, task.id)).toEqual([]);
		expect(
			run.service.troubles.all().filter((one) => troubleOpen(one)),
		).toEqual([]);
		expect(escalationState(run.service.escalations.byId(id)!)).toBe("open");
	});

	it("a member whose task holds a draft is not nagged while the draft waits: the next move is DevHub's or the leader's, not the member's", async () => {
		const run = world({ drafts: true });
		const task = run.service.tasks.newTask({ title: "仕上げ" });
		// A leader's fork raises on it and works on: the task's draft, held
		// while its raiser works.
		const FORK = anAgentId("f0f0f0f0-0000-4000-8000-000000000000");
		run.agents.push({
			...run.agents.find((one) => one.id === ORCH)!,
			id: FORK,
			name: "fork",
			status: "working",
		});
		const draft = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "マージしてよいか",
			markdown: BODY,
			raisedBy: FORK,
		});
		// Its member bound at rest, then a turn of its own over.
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		for (let i = 0; i < 3; i += 1) {
			run.later(61_000);
			await loopTurn();
		}
		expect(isDraft(run.service.escalations.byId(draft.id)!)).toBe(true);
		expect(nags(run)).toEqual([]);
		expect(noticesOf(run, task.id)).toEqual([]);
		// Its raiser gone: shown, and the member still not nagged.
		run.agents.splice(
			run.agents.findIndex((each) => each.id === FORK),
			1,
		);
		run.service.observe();
		expect(isPending(run.service.escalations.byId(draft.id)!)).toBe(true);
		expect(nags(run)).toEqual([]);
	});

	it("nags again, not stalled, when the task moved since the nag", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "進む" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(1);
		await loopTurn();
		// Its substance changed: a new condition, a new first nag.
		run.store.edit(task.id, { title: "進む (範囲を変えた)" }, run.clock.now());
		run.status(WORKER, "working");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		expect(nags(run)).toHaveLength(2);
		expect(noticesOf(run, task.id)).toEqual([]);
	});

	it("a restart keeps the ladder: the member told before it is not told twice; its rung read back, the next is the leader's audit, once (F8)", async () => {
		const dir = makeTempDir("nag-");
		const first = world({ store: TaskStore.load(dir).store });
		const task = first.service.tasks.newTask({ title: "止まる" });
		first.service.tasks.bindTask(task.id, WORKER);
		first.status(WORKER, "working");
		first.status(WORKER, "idle");
		await loopTurn();
		expect(nags(first)).toHaveLength(1);
		first.store.flush();
		const second = world({ store: TaskStore.load(dir).store });
		const audits = () =>
			second.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text.startsWith(`[task.notice] %${String(task.id)}`) &&
					one.text.includes("[member_ignored]"),
			);
		expect(
			forMemberOf(second, task.id)
				.find((one) => one.kind === "no_progress")
				?.rungs?.map((one) => one.to),
		).toEqual(["member"]);
		observeAll(second, [followed(WORKER)]);
		second.status(WORKER, "working");
		second.status(WORKER, "idle");
		await loopTurn();
		expect(nags(second)).toEqual([]);
		expect(audits()).toHaveLength(1);
		for (let pass = 0; pass < 3; pass += 1) second.later(61_000);
		expect(audits()).toHaveLength(1);
	});

	it("a commit the member made counts as the task moving: told again (a new event), not audited", async () => {
		let head = "a".repeat(40);
		const run = world({
			branchHeads: (_task, names) =>
				Promise.resolve(Object.fromEntries(names.map((name) => [name, head]))),
		});
		const task = run.service.tasks.newTask({ title: "コミットする" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await loopTurn();
		await loopTurn();
		expect(nags(run)).toHaveLength(1);
		// Its turn on the nag commits.
		head = "b".repeat(40);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await loopTurn();
		await loopTurn();
		expect(nags(run)).toHaveLength(2);
		expect(noticesOf(run, task.id)).toEqual([]);
		expect(asks(run, task.id)).toEqual([]);
		// The next turn commits nothing: the leader's audit.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await loopTurn();
		await loopTurn();
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("[member_ignored]");
	});

	it("the member's HEAD read a first time is not the task moving: after a restart nothing is told twice", async () => {
		const branchHeads = () => Promise.resolve({ HEAD: "a".repeat(40) });
		const run = world({ branchHeads });
		const task = run.service.tasks.newTask({ title: "止まる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await loopTurn();
		await loopTurn();
		expect(nags(run)).toHaveLength(1);
		const again = world({
			store: readBack(run),
			start: run.clock.now(),
			branchHeads,
		});
		again.service.modes.setMode("full");
		await loopTurn();
		// Its turn on the nag ends with nothing moved: the leader's audit.
		again.status(WORKER, "working");
		again.status(WORKER, "idle");
		await loopTurn();
		await loopTurn();
		expect(nags(again)).toEqual([]);
		expect(asks(again, task.id)).toHaveLength(1);
	});

	it("a member whose turn on the notice was cut is not said to have ignored it", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "切れる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await loopTurn();
		run.status(WORKER, "working");
		run.setStatus(WORKER, "idle");
		const worker = run.agents.find((one) => one.id === WORKER) as {
			lastTurn?: { outcome: "completed" | "interrupted" };
		};
		worker.lastTurn = { outcome: "interrupted" };
		run.later(1_000);
		await loopTurn();
		expect(asks(run, task.id)).toHaveLength(1);
		expect(asks(run, task.id)[0]).toContain("[member_cut]");
		expect(asks(run, task.id)[0]).not.toContain("member_ignored");
	});
});
