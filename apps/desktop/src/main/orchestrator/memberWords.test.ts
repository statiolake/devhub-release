import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { requestId } from "../../model/conversation.js";
import { aRequestChoice } from "../../model/conversation.testKit.js";
import { sessionId, type AgentId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { injected } from "../../model/injectedTexts.js";
import type { PermissionAsk } from "../../model/conversationReadings.js";
import type { MemberResume } from "./memberWords.js";
import { INTERRUPT_GRACE_MS } from "./memberWords.js";
import { troubleOpen } from "../../model/troubles.js";
import { HANDOVER_MS } from "./handover.js";
import {
	newAgent,
	observeAll,
	noticesOf,
	forMemberOf,
	readBack,
	ISSUE1,
	ORCH,
	WORKER,
	OTHER,
	closeInStore,
	stalls,
	causes,
	failures,
	world,
	nags,
	startFailedOf,
	followed,
	issueAt,
} from "./orchestratorWorld.testKit.js";

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	// The main leader is told the master's answers to escalations and
	// nothing else of the work: an instruction to a member is in the
	// decision log, not copied to it.
	it("does not copy the person's instruction to a member to the main leader", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.memberWords.instruct(task.id, "先に README を直して");
		expect(
			run.to.filter(
				(one) =>
					one.agent === ORCH && one.text.includes("先に README を直して"),
			),
		).toEqual([]);
	});

	// The master's words for a task with no member go to
	// the leader, who owns the task — at once, as no event, the task active
	// until its turn on them is over; never kept for a member bound later.
	describe("the master's instruction to a task with no member", () => {
		const leaderSaid = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === ORCH && one.text.includes(words));

		it("goes to the leader at once, naming the task, and the board says the leader receives it", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			const open = () => run.service.board.taskWire(run.store.task(task.id)!);
			expect(open().instructTo).toBe("leader");
			run.service.memberWords.instruct(task.id, "先に README を直して");
			const said = leaderSaid(run, "先に README を直して");
			expect(said).toHaveLength(1);
			expect(said[0]!.text).toBe(
				`${injected("instruction_leader", { TASK: String(task.id), TITLE: task.title })}\n先に README を直して`,
			);
			expect(said[0]!.text.startsWith(`%${String(task.id)} `)).toBe(true);
			// The leader has them: nothing waits for a member.
			expect(open().instruction).toBeUndefined();
			// Active from the words to the end of the leader's turn on them:
			// nothing is notified meanwhile (no start_member).
			run.later(61_000);
			await loopTurn();
			// 確認中: the leader's turn on the words is about it.
			expect(run.service.states.all().get(task.id)?.kind).toBe("checking");
			// Its leader rows (start_member) stand as facts, untold.
			expect(
				noticesOf(run, task.id).filter((one) => (one.rungs?.length ?? 0) > 0),
			).toEqual([]);
			expect(
				run.to.filter(
					(one) =>
						one.agent === ORCH &&
						one.text.includes("[task.notice]") &&
						one.text.includes("start_member"),
				),
			).toEqual([]);
			run.routerDone();
			expect(run.store.task(task.id)?.instruction).toBeUndefined();
			// A member bound later is not told the words again.
			run.service.tasks.bindTask(task.id, WORKER);
			await loopTurn();
			expect(open().instructTo).toBe("member");
			expect(
				run.to.filter(
					(one) =>
						one.agent === WORKER && one.text.includes("先に README を直して"),
				),
			).toEqual([]);
		});

		it("stay on the task until the leader's turn on them is over: DevHub gone before that, they are given again, once", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.memberWords.instruct(task.id, "先に README を直して");
			expect(leaderSaid(run, "先に README を直して")).toHaveLength(1);
			expect(run.store.task(task.id)?.instruction).toMatchObject([
				{ from: "person", text: "先に README を直して" },
			]);
			const again = world({ store: readBack(run), start: run.clock.now() });
			for (let pass = 0; pass < 3; pass += 1) {
				again.service.observe();
				await loopTurn();
			}
			expect(leaderSaid(again, "先に README を直して")).toHaveLength(1);
			again.routerDone();
			expect(again.store.task(task.id)?.instruction).toBeUndefined();
			again.later(61_000);
			await loopTurn();
			expect(leaderSaid(again, "先に README を直して")).toHaveLength(1);
		});

		it("the same words given twice are two things the master said: each has its turn", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.memberWords.instruct(task.id, "続けて");
			run.later(1_000);
			run.service.memberWords.instruct(task.id, "続けて");
			run.routerDone();
			run.routerDone();
			expect(leaderSaid(run, "続けて")).toHaveLength(2);
			expect(run.store.task(task.id)?.instruction).toBeUndefined();
		});

		it("with no leader either, stay on the task, said on it at once, and go to the leader once one runs", () => {
			const run = world({ leaderUnlisted: true });
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.memberWords.instruct(task.id, "先に README を直して");
			run.service.memberWords.instruct(task.id, "そのあとで移行して");
			expect(run.store.task(task.id)?.instruction).toMatchObject([
				{ from: "person", text: "先に README を直して" },
				{ from: "person", text: "そのあとで移行して" },
			]);
			expect(stalls(run)).toEqual([]);
			expect(causes(run)).toEqual([["no_leader", [task.id]]]);
			const [raised] = run.service.troubles.all().filter(troubleOpen);
			expect(raised).toMatchObject({ taskId: task.id, blocking: true });
			expect(raised!.markdown).toContain("Orchestrator を起動");
			expect([...run.notices.keys()].join()).not.toContain("instruction");
			run.agents.unshift({
				id: ORCH,
				name: "orchestrator",
				workspaceId: aWorkspaceId("w"),
				status: "idle",
				close: "idle",
				presentation: "gui",
			});
			run.later(1_000);
			// One turn each, in the order given: the second goes once the
			// leader's turn on the first is over.
			expect(leaderSaid(run, "先に README を直して")).toHaveLength(1);
			expect(leaderSaid(run, "そのあとで移行して")).toEqual([]);
			expect(
				run.service.board.taskWire(run.store.task(task.id)!).instruction,
			).toBeUndefined();
			run.routerDone();
			expect(leaderSaid(run, "先に README を直して")).toHaveLength(1);
			expect(leaderSaid(run, "そのあとで移行して")).toHaveLength(1);
			run.routerDone();
			expect(run.store.task(task.id)?.instruction).toBeUndefined();
			expect(failures(run, task.id)).toEqual([]);
			expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe(
				"over",
			);
		});
	});

	it("sends the person's instruction to the member even while it works, and in off", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.service.memberWords.instruct(task.id, "先に README を直して");
		await nextMoment();
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("先に README を直して"),
			);
		expect(told()).toHaveLength(1);
		expect(told()[0]!.text).toMatch(/^マスターより: 先に README を直して/u);
		await loopTurn();
		expect(run.store.task(task.id)?.instruction).toBeUndefined();
		// Off: still the person's words go, and nothing else.
		run.service.modes.setMode("off");
		await nextMoment();
		run.status(WORKER, "idle");
		await nextMoment();
		run.service.memberWords.instruct(task.id, "やっぱり止めて");
		await nextMoment();
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("やっぱり止めて"),
			),
		).toHaveLength(1);
		expect(nags(run)).toEqual([]);
	});

	describe("the person's instruction interrupts", () => {
		/** A world whose members' turns can be interrupted, each one recorded. */
		const interrupting = (
			interrupt: (agentId: AgentId) => Promise<void> = () => Promise.resolve(),
		) => {
			const steps: string[] = [];
			const run = world({
				ports: {
					interruptTurn: (agentId) => {
						steps.push(`interrupt ${agentId}`);
						return interrupt(agentId);
					},
				},
			});
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, WORKER);
			const told = (words: string) =>
				run.to.filter(
					(one) => one.agent === WORKER && one.text.includes(words),
				);
			return { run, task, steps, told };
		};

		it("a member at work: its turn is interrupted first, then the words go once it ended", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "working");
			run.service.memberWords.instruct(task.id, "先に README を直して");
			await loopTurn();
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			// Held on the task until the turn has ended: never typed over it.
			expect(told("先に README を直して")).toEqual([]);
			expect(run.store.task(task.id)?.instruction).toHaveLength(1);
			run.status(WORKER, "idle");
			await loopTurn();
			expect(told("先に README を直して")).toHaveLength(1);
			expect(told("先に README を直して")[0]!.text).toMatch(
				/^マスターより: 先に README を直して/u,
			);
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			expect(run.store.task(task.id)?.instruction).toBeUndefined();
			expect(
				run.logs.some((line) => line.includes("its turn interrupted for it")),
			).toBe(true);
		});

		it("a member not at work: nothing interrupted, the words go at once", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "idle");
			run.service.memberWords.instruct(task.id, "メモを残して");
			await loopTurn();
			expect(steps).toEqual([]);
			expect(told("メモを残して")).toHaveLength(1);
		});

		it("a member waiting on a permission prompt: not interrupted, the words go as before", async () => {
			const { run, task, steps, told } = interrupting();
			const agent = run.agents.find((each) => each.id === WORKER) as {
				permission?: unknown;
			};
			agent.permission = {
				request: requestId("r1"),
				what: "rm -rf build",
				choices: [aRequestChoice({ id: "allow", tone: "allow" })],
			} satisfies PermissionAsk;
			run.status(WORKER, "waiting");
			run.service.memberWords.instruct(task.id, "消さないで");
			await loopTurn();
			expect(steps).toEqual([]);
			expect(told("消さないで")).toHaveLength(1);
		});

		it("the leader's words to a member at work interrupt nothing: they go at its next input point, as before", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "working");
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
			await loopTurn();
			expect(steps).toEqual([]);
			expect(told("続けて")).toHaveLength(1);
		});

		it("a burst is one interrupt: every word given meanwhile goes in one message, in order", async () => {
			const { run, task, steps, told } = interrupting();
			run.status(WORKER, "working");
			run.service.memberWords.instruct(task.id, "一つ目");
			run.service.memberWords.instruct(task.id, "二つ目");
			await loopTurn();
			run.later(1_000);
			run.service.memberWords.instructMember(task.id, "リーダーの三つ目");
			run.service.memberWords.instruct(task.id, "四つ目");
			await loopTurn();
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			expect(told("一つ目")).toEqual([]);
			run.status(WORKER, "idle");
			await loopTurn();
			const message = told("一つ目");
			expect(message).toHaveLength(1);
			const text = message[0]!.text;
			const at = ["一つ目", "二つ目", "リーダーの三つ目", "四つ目"].map(
				(words) => text.indexOf(words),
			);
			expect(at.every((one) => one >= 0)).toBe(true);
			expect([...at].sort((a, b) => a - b)).toEqual(at);
			expect(steps).toEqual([`interrupt ${WORKER}`]);
			// Its next turn at work: the person's next words interrupt again.
			run.status(WORKER, "working");
			run.service.memberWords.instruct(task.id, "五つ目");
			await loopTurn();
			expect(steps).toEqual([`interrupt ${WORKER}`, `interrupt ${WORKER}`]);
		});

		it("a turn that does not end after the interrupt, or an interrupt that fails: the words go at its next input point, said in the log", async () => {
			const stuck = interrupting();
			stuck.run.status(WORKER, "working");
			stuck.run.service.memberWords.instruct(stuck.task.id, "止まって");
			await loopTurn();
			expect(stuck.told("止まって")).toEqual([]);
			stuck.run.pass(INTERRUPT_GRACE_MS);
			await loopTurn();
			expect(stuck.told("止まって")).toHaveLength(1);
			expect(stuck.run.logs.some((line) => line.includes("did not end"))).toBe(
				true,
			);
			const failing = interrupting(() => Promise.reject(new Error("gone")));
			failing.run.status(WORKER, "working");
			failing.run.service.memberWords.instruct(failing.task.id, "止まって");
			await loopTurn();
			expect(failing.told("止まって")).toHaveLength(1);
			expect(
				failing.run.logs.some((line) =>
					line.includes("could not be interrupted (gone)"),
				),
			).toBe(true);
		});
	});

	it("an instruction starts past the limit, and counts only once taken: nothing added to the header's queue, and a no_progress decided before it is dropped (R5)", async () => {
		let take: ((ok: boolean) => void) | undefined;
		const run = world({
			maxRunning: 1,
			taken: (agent) =>
				agent === WORKER
					? new Promise<boolean>((resolve) => {
							take = resolve;
						})
					: undefined,
		});
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, OTHER);
		run.status(OTHER, "working");
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.observe();
		await loopTurn();
		const header = () => run.service.board.wire().plan.run;
		const before = header();
		run.service.memberWords.instruct(task.id, "先に README を直して");
		// The limit is full (the other task works); the instruction goes all
		// the same, and adds nothing to the header's queue.
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("README"),
			),
		).toHaveLength(1);
		expect(header()?.accepted).toEqual(before?.accepted);
		// Taken: the task counts, and the no_progress decided before it
		// (waiting behind the limit) is dropped: its member is not told it
		// before its turn on the instruction is seen.
		take?.(true);
		await loopTurn();
		run.service.observe();
		await loopTurn();
		expect(run.store.task(task.id)?.instruction).toBeUndefined();
		expect(nags(run)).toEqual([]);
	});

	it("never sends the same words twice while they are on their way: an instruction not taken yet is not sent again by a pass, nor nagged", async () => {
		let take: ((ok: boolean) => void) | undefined;
		const run = world({
			taken: (agent) =>
				agent === WORKER
					? new Promise<boolean>((resolve) => {
							take = resolve;
						})
					: undefined,
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.memberWords.instruct(task.id, "メモを残して");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("メモを残して"),
			);
		expect(told()).toHaveLength(1);
		for (let pass = 0; pass < 3; pass++) {
			run.later(60_000);
			run.service.observe();
			await loopTurn();
		}
		expect(told()).toHaveLength(1);
		expect(nags(run)).toEqual([]);
		take?.(true);
		await loopTurn();
		run.service.observe();
		await loopTurn();
		expect(told()).toHaveLength(1);
		expect(run.store.task(task.id)?.instruction).toBeUndefined();
	});

	describe("words that wait for the member's input point", () => {
		/** A member that takes nothing until the test says, and what it was sent. */
		const waiting = () => {
			const takes: ((ok: boolean | "withdrawn") => void)[] = [];
			const run = world({
				taken: (agent) =>
					agent === WORKER
						? new Promise((resolve) => {
								takes.push(resolve);
							})
						: undefined,
			});
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.tasks.bindTask(task.id, WORKER);
			const told = (words: string) =>
				run.to.filter((one) => one.agent === WORKER && one.text.includes(words))
					.length;
			const passes = async () => {
				for (let pass = 0; pass < 3; pass += 1) {
					run.service.observe();
					await loopTurn();
				}
			};
			const words = () => run.store.task(task.id)?.instruction;
			return { run, task, takes, told, passes, words };
		};

		it("are taken back while the person talks with the member, stay on the task, and go once afterwards", async () => {
			const { run, task, takes, told, passes, words } = waiting();
			run.service.memberWords.instructMember(task.id, "メモを残して");
			await passes();
			expect(told("メモを残して")).toBe(1);

			run.service.directTalk.setDirectTalk(WORKER, true);
			await passes();
			expect(told("メモを残して")).toBe(1);
			expect(words()).toHaveLength(1);
			expect(run.store.task(task.id)?.failedActs ?? []).toEqual([]);

			run.service.directTalk.setDirectTalk(WORKER, false);
			await passes();
			expect(told("メモを残して")).toBe(2);
			takes.at(-1)?.(true);
			await passes();
			expect(told("メモを残して")).toBe(2);
			expect(words()).toBeUndefined();
		});

		it("are not taken back when they are the person's own", async () => {
			const { run, task, takes, told, passes, words } = waiting();
			run.service.memberWords.instruct(task.id, "先に README を直して");
			run.service.directTalk.setDirectTalk(WORKER, true);
			await passes();
			takes[0]?.(true);
			await passes();
			expect(told("先に README を直して")).toBe(1);
			expect(words()).toBeUndefined();
		});

		it("are not said again once the person took them out of the conversation", async () => {
			const { run, task, takes, told, passes, words } = waiting();
			run.service.memberWords.instructMember(task.id, "メモを残して");
			await passes();
			takes.at(-1)?.("withdrawn");
			await passes();
			expect(told("メモを残して")).toBe(1);
			expect(words()).toBeUndefined();
			expect(run.store.task(task.id)?.failedActs ?? []).toEqual([]);
		});
	});

	it("keeps an instruction that was not taken, and sends it again on the next pass", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		run.service.directTalk.setDirectTalk(WORKER, true);
		run.service.memberWords.instructMember(task.id, "メモを残して");
		// The person talks with the member: the leader's words wait, never
		// dropped (the person's own go at once).
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("メモを残して"),
			),
		).toEqual([]);
		expect(run.store.task(task.id)?.instruction).toHaveLength(1);
		run.service.directTalk.setDirectTalk(WORKER, false);
		run.service.observe();
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("メモを残して"),
			),
		).toHaveLength(1);
	});

	it("resumes a stopped member with its events as the first message, in DevHub's own words", async () => {
		const starts: MemberResume[] = [];
		const run = world({
			items: [],
			resumeMember: (start) => {
				starts.push(start);
				return Promise.resolve(anAgentId("resumed"));
			},
		});
		const task = run.service.tasks.newTask({ title: "API整理", issue: ISSUE1 });
		run.service.tasks.bindTask(task.id, WORKER);
		observeAll(run, [
			followed(WORKER, {
				name: "worker",
				named: true,
				session: sessionId("s-1"),
			}),
		]);
		// Its agent closes: the member is resumable, no longer live.
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run, []);
		run.invariant.items = [
			issueAt(ISSUE1, { title: "API整理", comments: { count: 0 } }),
		];
		run.later(1_000);
		await nextMoment();
		run.invariant.items = [
			issueAt(ISSUE1, {
				title: "API整理",
				comments: {
					count: 1,
					last: {
						author: "carol",
						devhub: false,
						mine: false,
					},
				},
			}),
		];
		run.later(1_000);
		await loopTurn();
		// Nobody moved it: told so first, by resuming it.
		expect(starts[0]).toEqual({
			agentId: WORKER,
			text: expect.stringMatching(/^システム: %\d+: 作業が止まっています/su),
			pictures: [],
		});
		// Handed over, its agent never seen at work: the task stays 処理中
		// (no second resume on the session) until HANDOVER_MS, logged.
		run.later(1_000);
		await loopTurn();
		expect(starts).toHaveLength(1);
		run.later(HANDOVER_MS);
		await loopTurn();
		expect(run.logs.join("\n")).toMatch(/never seen at work: released/u);
		// Released unseen: a failed start, said to the leader as one.
		expect(startFailedOf(run, task.id)?.shown).toMatch(
			/エージェントが動く様子がなかったので手放しました/u,
		);
		expect(
			run.sent.filter(
				(one) =>
					one.startsWith("[task.notice]") && one.includes("start_failed"),
			),
		).toHaveLength(1);
		// The leader answers it, binding the member again (its agent still
		// closed): the failure is answered, its turn over, and the comment
		// goes the same way.
		run.service.tasks.bindTask(task.id, WORKER);
		expect(startFailedOf(run, task.id)).toBeUndefined();
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		run.later(1_000);
		await loopTurn();
		expect(starts[1]).toEqual({
			agentId: WORKER,
			text: expect.stringMatching(
				/^システム: %\d+: .* のコメントがあります。読んで、妥当かどうかを確認した上で対応してください/su,
			),
			pictures: [],
		});
		// Taken: the event is delivered, and is not sent again.
		expect(
			forMemberOf(run, task.id)
				.filter((one) => one.kind === "comment")
				.map((one) => one.rungs?.length),
		).toEqual([1]);
		run.later(1_000);
		await loopTurn();
		expect(
			starts.slice(2).some((one) => one.text.includes("のコメントがあります")),
		).toBe(false);
	});

	it("resumes a stopped member once: the resume handed over holds the task until its agent is seen at work (F18)", async () => {
		const NEW = anAgentId("c0ffee00-0000-4000-8000-000000000000");
		const starts: MemberResume[] = [];
		const run = world({
			resumeMember: (start) => {
				starts.push(start);
				// The resumed agent comes up, bound in the stopped one's place,
				// and is not seen working yet.
				run.agents.push({
					id: NEW,
					name: "resumed",
					workspaceId: aWorkspaceId("w"),
					status: "idle",
					close: "idle",
					presentation: "gui",
				});
				run.service.tasks.succeedTaskAgent(task.id, WORKER, NEW);
				return Promise.resolve(anAgentId("resumed"));
			},
		});
		const task = run.service.tasks.newTask({ title: "再開" });
		run.service.tasks.bindTask(task.id, WORKER);
		observeAll(run, [
			followed(WORKER, {
				name: "worker",
				named: true,
				session: sessionId("s-1"),
			}),
		]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run, []);
		run.service.memberWords.instruct(task.id, "続きをやって");
		await loopTurn();
		expect(starts).toHaveLength(1);
		expect(starts[0]!.text).toContain("続きをやって");
		// Passes in the gap between the handover and the agent's first turn:
		// no second resume, no no_progress, the task 処理中.
		for (let i = 0; i < 3; i += 1) {
			run.later(15);
			await loopTurn();
		}
		expect(starts).toHaveLength(1);
		expect(
			run.to.filter((one) => one.text.includes("作業が止まっています")),
		).toEqual([]);
		expect(run.service.states.all().get(task.id)?.kind).toBe("processing");
		run.status(NEW, "working");
		// Seen at work: the hold is over. Its turn ends idle: now no_progress.
		run.status(NEW, "idle");
		await loopTurn();
		expect(starts).toHaveLength(1);
		expect(
			run.to.filter(
				(one) => one.agent === NEW && one.text.includes("作業が止まっています"),
			),
		).toHaveLength(1);
	});

	it("a resume that came up and binds its agent, idle past HANDOVER_MS, is no failed start: its member is there", async () => {
		const NEW = anAgentId("c0ffee00-0000-4000-8000-000000000001");
		const run = world({
			resumeMember: () => {
				run.agents.push({
					id: NEW,
					name: "resumed",
					workspaceId: aWorkspaceId("w"),
					status: "idle",
					close: "idle",
					presentation: "gui",
				});
				run.service.tasks.succeedTaskAgent(task.id, WORKER, NEW);
				return Promise.resolve(anAgentId("resumed"));
			},
		});
		const task = run.service.tasks.newTask({ title: "再開" });
		run.service.tasks.bindTask(task.id, WORKER);
		observeAll(run, [
			followed(WORKER, {
				name: "worker",
				named: true,
				session: sessionId("s-1"),
			}),
		]);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		observeAll(run, []);
		run.service.memberWords.instruct(task.id, "続きをやって");
		await loopTurn();
		run.later(HANDOVER_MS + 1_000);
		await loopTurn();
		expect(run.logs.join("\n")).toMatch(/never seen at work: released/u);
		expect(startFailedOf(run, task.id)).toBeUndefined();
		expect(noticesOf(run, task.id).map((one) => one.kind)).not.toContain(
			"start_failed",
		);
	});

	/** Task `title`'s member closed on session `s-1`, resumed as `resume` says; `opened` goes on with it. */
	const stopped = (resume: () => Promise<AgentId>, maxRunning?: number) => {
		const starts: MemberResume[] = [];
		const run = world({
			...(maxRunning === undefined ? {} : { maxRunning }),
			resumeMember: (start) => {
				starts.push(start);
				return resume();
			},
		});
		const task = run.service.tasks.newTask({ title: "再開" });
		run.service.tasks.bindTask(task.id, WORKER);
		observeAll(run, [
			followed(WORKER, {
				name: "worker",
				named: true,
				session: sessionId("s-1"),
			}),
		]);
		const close = (id: string) => {
			run.agents.splice(
				run.agents.findIndex((one) => one.id === id),
				1,
			);
			run.service.observe();
		};
		close(WORKER);
		return {
			run,
			task,
			starts,
			close,
			open: (id: AgentId, managed: boolean) => {
				run.agents.push({
					id,
					name: "the person's",
					workspaceId: aWorkspaceId("w"),
					status: "idle",
					close: "idle",
					presentation: "gui",
					managed,
					session: sessionId("s-1"),
				});
				run.service.observe();
			},
		};
	};
	const HOLDER = anAgentId("c0ffee00-0000-4000-8000-000000000002");

	it("a member's conversation another Agent opened while its resume waited is no failed start: its words wait, and go once that Agent closed", async () => {
		let held = true;
		const { run, task, starts, open, close } = stopped(
			() =>
				held
					? Promise.reject(new Error("another Agent runs it"))
					: Promise.resolve(anAgentId("resumed")),
			1,
		);
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, OTHER);
		run.status(OTHER, "working");
		await loopTurn();
		run.service.memberWords.instruct(task.id, "続きをやって");
		await loopTurn();
		expect(starts).toEqual([]);
		open(HOLDER, false);
		// The slot is free: the resume's turn comes.
		closeInStore(run, busy.id, "済み");
		run.service.observe();
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(5 * 60_000);
			run.service.observe();
			await loopTurn();
		}
		expect(starts).toEqual([]);
		expect(startFailedOf(run, task.id)).toBeUndefined();
		expect(run.service.troubles.all().filter(troubleOpen)).toEqual([]);
		held = false;
		close(HOLDER);
		await loopTurn();
		expect(starts.map((one) => one.text)).toEqual([
			expect.stringContaining("続きをやって"),
		]);
		expect(startFailedOf(run, task.id)).toBeUndefined();
	});

	it.each([true, false])(
		"a failed start is over once an Agent goes on with the member's conversation, however it was opened (managed: %s)",
		async (managed) => {
			const { run, task, open } = stopped(() =>
				Promise.reject(new Error("no such session")),
			);
			run.service.memberWords.instruct(task.id, "続きをやって");
			await loopTurn();
			expect(startFailedOf(run, task.id)).toBeDefined();
			open(HOLDER, managed);
			await loopTurn();
			expect(startFailedOf(run, task.id)).toBeUndefined();
		},
	);

	it("a start that failed beside a member at work stands: that member was there", async () => {
		const run = world({
			runStart: () => Promise.reject(new Error("ENOENT")),
		});
		const task = run.service.tasks.newTask({ title: "手伝い" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.memberWords.runBackground(task.id, newAgent(task.id));
		await loopTurn();
		run.service.observe();
		expect(startFailedOf(run, task.id)).toBeDefined();
	});

	it("refuses a second start of a task while one is in flight", () => {
		const run = world({
			maxRunning: 1,
			runStart: () => new Promise<string>(() => undefined),
		});
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, OTHER);
		run.status(OTHER, "working");
		const task = run.service.tasks.newTask({ title: "次" });
		const start = newAgent(task.id);
		run.service.memberWords.runBackground(task.id, start);
		expect(() => run.service.memberWords.runBackground(task.id, start)).toThrow(
			/にはもう始めているもの/u,
		);
	});

	it("never starts a run accepted for a task done meanwhile", async () => {
		const started: number[] = [];
		const run = world({
			maxRunning: 1,
			runStart: (id) => {
				started.push(id);
				return Promise.resolve("started");
			},
		});
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, OTHER);
		run.status(OTHER, "working");
		const task = run.service.tasks.newTask({ title: "要らなくなる" });
		run.service.memberWords.runBackground(task.id, newAgent(task.id));
		closeInStore(run, task.id, "要らなくなった");
		closeInStore(run, busy.id, "済み");
		run.service.observe();
		await loopTurn();
		expect(started).toEqual([]);
		expect(startFailedOf(run, task.id)).toBeUndefined();
	});
});
