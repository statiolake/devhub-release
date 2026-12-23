import { escalationsShown } from "./boardWire.testKit.js";
import { sessionId, type AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import {
	type EscalationId,
	escalationId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { knownItem, pullState } from "../../model/github.testKit.js";
import type { KnownItem } from "../../model/github.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { FORK_CAP } from "./forks.js";
import type { ForkTurn } from "./forkTurn.js";
import { describe, expect, it } from "vitest";
import type { PermissionAsk } from "../../model/conversationReadings.js";
import { TaskStore } from "./taskStore.js";
import { CONDITION_GONE_NOTE } from "../../model/forMaster.js";
import {
	escalationState,
	isDraft,
	isOpen,
	isPending,
} from "../../model/escalations.js";
import {
	YES_REPLY,
	SUPPRESS_NO,
	SUPPRESS_YES,
} from "../../model/escalationKinds.js";
import { RECHECK_NOTE } from "./escalations.js";
import { SCREENING_STALLED_NOTE } from "./stalledTasks.js";
import { RETRY_AFTER_MS } from "../../model/failedAct.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	observeAll,
	followed,
	forMemberOf,
	memberKeys,
	onTracking,
	readBack,
	ISSUE1,
	ORCH,
	WORKER,
	OTHER,
	tick,
	closeInStore,
	withPulls,
	failures,
	world,
	issue,
	REC,
	BODY,
} from "./orchestratorWorld.testKit.js";

describe("escalations: a task that changes under one", () => {
	it("never withdraws a question itself when its task changes but not its workflow state: it stays open, and its answer is told as given", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "staging で先に流す", reversible: true },
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		await tick();
		run.later(61_000);
		await tick();
		run.store.edit(task.id, { title: "移行 (範囲変更)" }, run.clock.now);
		run.later(61_000);
		await tick();
		run.later(30 * 60_000);
		await tick();
		// Open, on the 質問 tab, until the hour.
		expect(run.service.escalations.byId(one.id)?.withdrawn).toBeUndefined();
		expect(
			tasksIn(run.service.board.wire(), "answer")
				.filter((each) => !onTracking(run, { taskId: each.id }))
				.map((each) => each.id),
		).toEqual([task.id]);
		expect(run.sent.join("\n")).not.toContain("escalation.withdrawn");
		await run.service.answers.give(one.id, YES_REPLY, YES_REPLY);
		await tick();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"answered",
		);
		expect(run.store.task(task.id)?.approvals?.["deliverable"]).toBeUndefined();
		const told = run.sent.find((text) =>
			text.startsWith(`!${String(one.id)} `),
		);
		expect(told).toContain("推奨どおり: staging で先に流す");
	});

	it("takes 「はい（推奨どおり）」 on a recommendation, and tells the orchestrator what to do", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { text: "staging で先に流す", reversible: true },
			taskId: task.id,
			title: "順序",
			markdown: BODY,
		});
		await tick();
		await run.service.answers.give(one.id, YES_REPLY, YES_REPLY);
		await tick();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"answered",
		);
		expect(run.sent.join("\n")).toContain("推奨どおり: staging で先に流す");
	});
});

describe("a question's contact agent", () => {
	const ask = (
		run: ReturnType<typeof world>,
		taskId: TaskId,
		agentId?: AgentId,
	) =>
		run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId,
			title: "本番DB",
			markdown: BODY,
			...(agentId === undefined ? {} : { agentId }),
		});

	it("names every rule a raise breaks at once: an event's buttons by rule and the leader's contact", () => {
		const run = world({ strictContact: true });
		const task = run.service.tasks.newTask({ title: "通知" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		let refusal = "";
		try {
			run.service.escalations.raise({
				origin: "leader",
				kind: "suppress_event",
				suppress: { event: "no_progress", subject: "" },
				options: ["止める", "止めない"],
				taskId: task.id,
				title: "通知を止めてよいか",
				markdown: BODY,
				raisedBy: ORCH,
			});
		} catch (failure: unknown) {
			refusal = (failure as Error).message;
		}
		expect(refusal).toMatch(/^直すことが 2 つあります/u);
		expect(refusal).toContain(
			"--option はただの問いのボタンです。--event の問いのボタンは規則で",
		);
		expect(refusal).toContain("--agent を付けてください");
		// A kind's own buttons, passed as they are, are no problem.
		expect(
			run.service.escalations.raise({
				origin: "leader",
				kind: "suppress_event",
				suppress: { event: "no_progress", subject: "" },
				options: [SUPPRESS_YES, SUPPRESS_NO],
				taskId: task.id,
				title: "通知を止めてよいか",
				markdown: BODY,
				raisedBy: ORCH,
				agentId: WORKER,
			}).kind,
		).toBe("suppress_event");
	});
	it("is required of an agent's raise on a task with agents, one of the task's, and named to the orchestrator with the answer", async () => {
		const run = world({ strictContact: true });
		const task = run.service.tasks.newTask({ title: "移行" });
		// No agent: none to name, and naming one is refused.
		expect(ask(run, task.id).agentId).toBeUndefined();
		const other = run.service.tasks.newTask({ title: "別件" });
		run.service.tasks.bindTask(other.id, [WORKER], "primary");
		run.service.tasks.bindTask(other.id, [OTHER], "secondary");
		// Raised by an agent (the leader), it names the one it is from.
		expect(() =>
			run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				taskId: other.id,
				title: "本番DB",
				markdown: BODY,
				raisedBy: ORCH,
			}),
		).toThrow(/--agent を付けてください/u);
		// Raised by no agent (the person's
		// terminal), it may name none: the answer goes to the leader.
		const outside = ask(run, other.id);
		expect(outside.agentId).toBeUndefined();
		run.service.escalations.withdraw(outside.id, "要らない", { who: "leader" });
		expect(() => ask(run, other.id, ORCH)).toThrow(
			/のエージェントではありません/u,
		);
		const one = ask(run, other.id, OTHER);
		expect(one.agentId).toBe(OTHER);
		run.sent.length = 0;
		// Words: a handler's (a recommended "yes" goes to the agent directly).
		await run.service.answers.give(one.id, "進めて");
		const answered = run.of("person.answered").at(-1)!.event;
		expect(answered).toMatchObject({
			contact: OTHER,
			agents: [{ id: OTHER }],
		});
		expect(run.service.events.line(answered)).toContain(`agent send ${OTHER}`);
	});

	it("changes with escalation edit while the question is open, to another of the task's agents", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "別件" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.tasks.bindTask(task.id, [OTHER], "secondary");
		const one = ask(run, task.id, WORKER);
		expect(
			run.service.escalations.editEscalation(one.id, { agentId: OTHER })
				.agentId,
		).toBe(OTHER);
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).escalations[0],
		).toMatchObject({
			agentId: OTHER,
		});
		expect(() =>
			run.service.escalations.editEscalation(one.id, { agentId: ORCH }),
		).toThrow(/のエージェントではありません/u);
		run.service.escalations.withdraw(one.id, "要らない", { who: "leader" });
		expect(() =>
			run.service.escalations.editEscalation(one.id, { agentId: WORKER }),
		).toThrow(/は閉じています/u);
	});
});

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	// What DevHub sends a task's member — a delivery of its events, an
	// instruction — makes it run, so the task's shown escalation is
	// withdrawn first (the invariant, "Escalations and running members":
	// none is shown while its member runs). A notice turn to the leader does
	// not (as on main). Nothing keeps one: not the person typing an answer
	// to it, not its being DevHub's own — what of DevHub's stands until
	// answered goes on a tracking task.
	it("a draft waits while its member is about to run — words on their way — and is shown once that turn is over; events wait behind an open draft: never shown, then withdrawn", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		// The nag at the bind taken, its turn over.
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		await tick();
		run.status(WORKER, "idle");
		await tick();
		const draft = (title: string) =>
			run.raiseDraft({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title,
				markdown: BODY,
			});
		const state = (id: EscalationId) =>
			escalationState(run.service.escalations.byId(id)!);
		// Words on their way: the leader's instruction, sent, not taken yet.
		expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
			"live",
		);
		const first = draft("一つめ");
		await tick();
		run.service.observe();
		await tick();
		expect(state(first.id)).toBe("draft");
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		await tick();
		expect(state(first.id)).toBe("draft");
		run.status(WORKER, "idle");
		await tick();
		expect(state(first.id)).toBe("open");
		await run.service.answers.give(first.id, "あとで");
		await tick();
		run.routerDone();
		await tick();
		// The no_progress that went then taken, its turn over (the leader's
		// audit follows, its turn running).
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		await tick();
		run.status(WORKER, "idle");
		await tick();
		// A draft, with the member's event standing (nothing moved since its
		// turn, no_progress): an escalation open holds what would be told (it
		// waits for the person), so the draft is shown and the event waits
		// for it to close — never sent to withdraw it.
		const second = draft("二つめ");
		await tick();
		run.routerDone();
		await tick();
		// Nothing was sent to the member since: it does not run, and the
		// draft is shown.
		await new Promise((resolve) => setImmediate(resolve));
		expect(state(second.id)).toBe("open");
		const toMember = () => run.to.filter((one) => one.agent === WORKER).length;
		const before = toMember();
		run.later(61_000);
		await tick();
		run.routerDone();
		await tick();
		expect(toMember()).toBe(before);
		await run.service.answers.give(second.id, "あとで");
		await tick();
		run.routerDone();
		await tick();
		run.later(61_000);
		await tick();
		expect(toMember()).toBe(before + 1);
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "working");
		await tick();
		run.status(WORKER, "idle");
		await tick();
		// Nothing was shown and then withdrawn on the way.
		expect(
			run.service.escalations
				.all()
				.filter((one) => one.withdrawn !== undefined),
		).toEqual([]);
	});

	describe("what DevHub sends a task's member: its shown escalation is withdrawn once the member runs on it, not before", () => {
		const open = (run: ReturnType<typeof world>, task: TaskId) =>
			run.service.escalations
				.all()
				.filter(
					(one) => one.taskId === task && escalationState(one) === "open",
				);
		/**
		 * The member's event: nothing moved since its turn (`no_progress`),
		 * which stands whenever it is idle; this only names the moment.
		 */
		const event = (_run: ReturnType<typeof world>, _task: number) => undefined;
		const toWorker = (run: ReturnType<typeof world>, words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		/**
		 * Task A with an escalation shown on it: raised as its draft while
		 * the member works, shown the moment it stops. The leader's, or its
		 * member's (screened, released).
		 */
		const shown = async (
			by: "leader" | "member" = "leader",
			options: Parameters<typeof world>[0] = {},
		) => {
			const run = world(options);
			const task = run.service.tasks.newTask({ title: "A" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			await tick();
			run.status(WORKER, "working");
			await tick();
			const one = run.raiseDraft(
				by === "leader"
					? {
							origin: "leader",
							kind: "question",
							recommendation: REC,
							taskId: task.id,
							title: "進めてよいか",
							markdown: BODY,
						}
					: {
							origin: "member",
							kind: "question",
							taskId: task.id,
							title: "トークンが要る",
							markdown: BODY,
							agentId: WORKER,
						},
			);
			await tick();
			run.status(WORKER, "idle");
			await tick();
			if (by === "member") {
				run.service.escalations.screen(one.id, {
					by: "leader-1",
					reason: "マスターにしかできない",
				});
				run.routerDone();
				await tick();
			}
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			return { run, task, one };
		};

		it("its events wait while it is shown (it waits for the person); the member run on the leader's words withdraws it, the leader is told once, and the events go after", async () => {
			const { run, task, one } = await shown();
			await tick();
			event(run, task.id);
			run.later(61_000);
			await tick();
			expect(toWorker(run, "止まっています")).toEqual([]);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
			run.later(1_000);
			await tick();
			// The words taken.
			await new Promise((resolve) => setImmediate(resolve));
			// Delivered, not run on yet: it stands.
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			run.status(WORKER, "working");
			await tick();
			expect(open(run, task.id)).toEqual([]);
			expect(run.service.escalations.byId(one.id)?.withdrawn?.note).toBe(
				"メンバーが動き出したので取り下げ",
			);
			run.status(WORKER, "idle");
			await tick();
			run.routerDone();
			await tick();
			const told = run.sent.filter(
				(text) =>
					text.includes("report_withdrawn") &&
					text.includes(`!${String(one.id)}「進めてよいか」`),
			);
			expect(told).toHaveLength(1);
			expect(toWorker(run, "止まっています")).toHaveLength(1);
		});

		it("the leader's instruction to the member", async () => {
			const { run, task, one } = await shown();
			await tick();
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
			run.later(1_000);
			await tick();
			expect(toWorker(run, "続けて")).toHaveLength(1);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
			run.status(WORKER, "working");
			await tick();
			expect(open(run, task.id)).toEqual([]);
		});

		it("a member's own, withdrawn: its member told how to raise it again by the task's instruction, durably, after what it runs on", async () => {
			const { run, task, one } = await shown("member");
			event(run, task.id);
			run.later(61_000);
			run.status(WORKER, "working");
			expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
				"withdrawn",
			);
			// Kept on the task until delivered (`Task.instruction`): never
			// lost to a send that fails meanwhile, nor to a restart.
			expect(
				readBack(run)
					.task(task.id)
					?.instruction?.map((each) => each.text)
					.join("\n"),
			).toContain(`escalation reraise ${String(one.id)}`);
			run.status(WORKER, "idle");
			await new Promise((resolve) => setImmediate(resolve));
			run.later(1_000);
			expect(
				toWorker(run, `escalation reraise ${String(one.id)}`),
			).toHaveLength(1);
		});

		it("a member's own whose contact is not the agent DevHub delivers to: the words to raise it again are the task's, never dropped", async () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "A" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.service.tasks.bindTask(task.id, [OTHER], "secondary");
			// OTHER raises in its turn; WORKER is the one that works later.
			run.status(OTHER, "working");
			const one = run.raiseDraft({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title: "トークンが要る",
				markdown: BODY,
				agentId: OTHER,
			});
			run.status(OTHER, "idle");
			run.service.escalations.screen(one.id, {
				by: "leader-1",
				reason: "マスターにしかできない",
			});
			run.routerDone();
			expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
				"open",
			);
			run.status(WORKER, "working");
			expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
				"withdrawn",
			);
			expect(
				(run.store.task(task.id)?.instruction ?? []).map((each) => each.text),
			).toEqual([
				expect.stringContaining(`escalation reraise ${String(one.id)}`),
			]);
			run.status(WORKER, "idle");
			await new Promise((resolve) => setImmediate(resolve));
			run.later(1_000);
			expect(
				run.to.filter((each) =>
					each.text.includes(`escalation reraise ${String(one.id)}`),
				),
			).toHaveLength(1);
		});

		it("words not taken (the agent ended first), the person talking to it directly, or a resume that fails: nothing withdrawn, nobody told", async () => {
			// Not taken.
			{
				const { run, task, one } = await shown("leader", {
					taken: (agent) =>
						agent === WORKER ? Promise.resolve(false) : undefined,
				});
				await tick();
				expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
					"live",
				);
				run.later(1_000);
				await tick();
				await new Promise((resolve) => setImmediate(resolve));
				run.later(1_000);
				await tick();
				expect(run.logs.join("\n")).toContain(
					"not taken (the agent ended first)",
				);
				expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
					"open",
				);
				expect(run.sent.join("\n")).not.toContain("report_withdrawn");
			}
			// Direct talk holds DevHub's words.
			{
				const { run, task, one } = await shown();
				await tick();
				run.service.directTalk.setDirectTalk(WORKER, true);
				await tick();
				event(run, task.id);
				run.later(61_000);
				await tick();
				await new Promise((resolve) => setImmediate(resolve));
				run.later(1_000);
				await tick();
				expect(toWorker(run, "止まっています")).toEqual([]);
				expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
					"open",
				);
			}
			// Its agent gone, the resume fails.
			{
				const first = await shown();
				await tick();
				observeAll(first.run, [
					followed(WORKER, { name: "fix", session: sessionId("s1") }),
				]);
				const run = world({
					store: TaskStore.inMemory(first.run.store.file),
					resumeMember: () => Promise.reject(new Error("no such session")),
				});
				await tick();
				run.agents.splice(
					run.agents.findIndex((each) => each.id === WORKER),
					1,
				);
				expect(
					run.service.memberWords.instructMember(first.task.id, "続けて"),
				).toBe("resumable");
				run.later(1_000);
				await tick();
				await new Promise((resolve) => setImmediate(resolve));
				run.later(1_000);
				await tick();
				expect(run.logs.join("\n")).toContain("no such session");
				expect(
					escalationState(run.service.escalations.byId(first.one.id)!),
				).toBe("open");
				expect(run.sent.join("\n")).not.toContain("report_withdrawn");
			}
		});

		it("the person typing an answer to it does not keep it: a running member and a shown escalation do not go together", async () => {
			const { run, task, one } = await shown();
			await tick();
			run.answering.add(one.id);
			event(run, task.id);
			run.later(61_000);
			await tick();
			run.status(WORKER, "working");
			await tick();
			expect(open(run, task.id)).toEqual([]);
			expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
				"withdrawn",
			);
		});

		it("a trouble is never withdrawn by its member running: blocking, it stays on its task through the leader's words and the run", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "A" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "working");
			const report = run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "壊れた",
				markdown: "壊れた",
				origin: "member",
				raisedBy: WORKER,
			});
			run.status(WORKER, "idle");
			expect(run.service.memberWords.instructMember(task.id, "続けて")).toBe(
				"live",
			);
			run.later(1_000);
			expect(toWorker(run, "続けて")).toHaveLength(1);
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
			run.later(61 * 60_000);
			expect(run.service.troubles.trouble(report.id)).toMatchObject({
				taskId: task.id,
				blocking: true,
			});
			expect(run.service.troubles.trouble(report.id)?.handled).toBeUndefined();
		});

		it("a blocking trouble raised on a task puts its escalation back to the task's draft — held, never withdrawn, nobody told; the report alone stands — the board, the popover, the page, the Sidebar's count and the CLI's list — and once the report is handled the escalation is shown again by the draft's promotion, as it was", async () => {
			const { run, task, one } = await shown("member");
			await tick();
			const toldBefore = readBack(run).task(task.id)?.instruction ?? [];
			const trouble = run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "worktree を作れない",
				markdown: "壊れた",
				origin: "leader",
			});
			// The leader's review of the report, a turn of its own, over.
			run.routerDone();
			await tick();
			// Held at once: back to the task's draft, not withdrawn.
			const held = run.service.escalations.byId(one.id)!;
			expect(held.withdrawn).toBeUndefined();
			expect(isDraft(held)).toBe(true);
			expect(held.draft?.held?.under).toEqual({
				kind: "trouble",
				id: trouble.id,
			});
			expect(open(run, task.id)).toEqual([]);
			// The wire every view reads: the report alone.
			const wire = run.service.board.taskWire(run.store.task(task.id)!);
			expect(wire.troubles?.map((each) => each.id)).toEqual([trouble.id]);
			expect(
				wire.escalations.filter(
					(each) => each.state === "open" || each.state === "screening",
				),
			).toEqual([]);
			// On the board's 回答待ち: the task, its report alone (a draft is
			// not the person's: no escalation of it, open or past).
			expect(
				tasksIn(run.service.board.wire(), "answer").find(
					(each) => each.id === task.id,
				)?.escalations,
			).toEqual([]);
			// `escalation list`: not listed either.
			expect(
				escalationsShown(run.service).find((each) => each.id === one.id),
			).toBeUndefined();
			expect(run.service.states.all().get(task.id)?.kind).toBe("answer");
			// Nobody is told: no words to its raiser, no notice to the leader.
			run.later(61 * 60_000);
			await tick();
			expect(readBack(run).task(task.id)?.instruction ?? []).toEqual(
				toldBefore,
			);
			expect(run.sent.join("\n")).not.toContain("report_withdrawn");
			// Held, the hour does not run for it.
			expect(isDraft(run.service.escalations.byId(one.id)!)).toBe(true);
			// Handled: the report goes, the escalation is shown again as it was.
			run.service.troubles.handleTrouble(trouble.id, "close");
			await tick();
			run.service.observe();
			await tick();
			const back = run.service.escalations.byId(one.id)!;
			expect(escalationState(back)).toBe("open");
			expect(held.screening).toBeDefined();
			expect(back.screening).toEqual(held.screening);
			expect(open(run, task.id).map((each) => each.id)).toEqual([one.id]);
		});

		it("a CLI's permission prompt shown on a task is held under a trouble raised there, never raised twice, and shown again once the report is handled; its member running meanwhile withdraws it as it would have shown", () => {
			const setUp = () => {
				const run = world();
				const task = run.service.tasks.newTask({ title: "A" });
				run.service.tasks.bindTask(task.id, [WORKER], "primary");
				const agent = run.agents.find((each) => each.id === WORKER) as {
					permission?: unknown;
				};
				agent.permission = {
					request: "r1",
					what: "rm -rf build",
					choices: [
						{
							id: "allow",
							label: "Allow once",
							tone: "allow",
							takesText: false,
						},
					],
				} satisfies PermissionAsk;
				run.status(WORKER, "waiting");
				run.later(3 * 60_000);
				run.service.observe();
				const prompt = run.service.escalations
					.all()
					.find((each) => each.taskId === task.id && isPending(each))!;
				expect(prompt.kind).toBe("question");
				const trouble = run.service.troubles.fileTrouble({
					taskId: task.id,
					blocking: true,
					title: "壊れた",
					markdown: "壊れた",
					origin: "leader",
				});
				// The leader's review of the report, a turn of its own, over.
				run.routerDone();
				return { run, task, agent, prompt, trouble };
			};
			{
				const { run, task, prompt, trouble } = setUp();
				run.later(60_000);
				run.service.observe();
				expect(
					run.service.escalations.byId(prompt.id)?.draft?.held?.under,
				).toEqual({ kind: "trouble", id: trouble.id });
				// One per condition: none raised beside it while it is held.
				expect(
					run.service.escalations
						.all()
						.filter((each) => each.taskId === task.id),
				).toHaveLength(1);
				run.service.troubles.handleTrouble(trouble.id, "close");
				run.later(1_000);
				run.service.observe();
				expect(
					run.service.escalations
						.all()
						.filter((each) => each.taskId === task.id && isPending(each))
						.map((each) => each.id),
				).toEqual([prompt.id]);
			}
			{
				// Answered in its conversation meanwhile, the member runs.
				const { run, agent, prompt } = setUp();
				delete agent.permission;
				run.status(WORKER, "working");
				run.service.observe();
				// The prompt read gone: what stood for it is withdrawn by its
				// condition (principle 1), held or shown.
				expect(run.service.escalations.byId(prompt.id)?.withdrawn?.note).toBe(
					CONDITION_GONE_NOTE,
				);
			}
		});

		it("under a standing trouble nothing else is shown on its task: an agent's escalation waits as the task's draft, the member's live request (a CLI's prompt) is not raised — nor put on a tracking task — and each comes by its normal path once the report is handled", () => {
			const run = world();
			const task = run.service.tasks.newTask({ title: "A" });
			run.service.tasks.bindTask(task.id, [WORKER], "primary");
			run.status(WORKER, "idle");
			const trouble = run.service.troubles.fileTrouble({
				taskId: task.id,
				blocking: true,
				title: "壊れた",
				markdown: "壊れた",
				origin: "leader",
			});
			// The leader's review of the report, a turn of its own, over.
			run.routerDone();
			const draft = run.raiseDraft({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: "進めてよいか",
				markdown: BODY,
			});
			const agent = run.agents.find((each) => each.id === WORKER) as {
				permission?: unknown;
			};
			agent.permission = {
				request: "r1",
				what: "rm -rf build",
				choices: [
					{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
				],
			} satisfies PermissionAsk;
			run.status(WORKER, "waiting");
			run.later(3 * 60_000);
			run.service.observe();
			const pending = () =>
				run.service.escalations
					.all()
					.filter((each) => isPending(each))
					.map((each) => [each.kind, each.taskId]);
			expect(pending()).toEqual([]);
			expect(isDraft(run.service.escalations.byId(draft.id)!)).toBe(true);
			// The report alone stands for the master.
			expect(
				run.service.board
					.taskWire(run.store.task(task.id)!)
					.troubles?.map((each) => each.id),
			).toEqual([trouble.id]);
			run.service.troubles.handleTrouble(trouble.id, "close");
			run.service.observe();
			// The prompt is raised by its rule; the draft waits behind it.
			expect(pending()).toEqual([["question", task.id]]);
			expect(isDraft(run.service.escalations.byId(draft.id)!)).toBe(true);
		});
	});
});

describe("closed escalations: removed from the store, nothing kept", () => {
	it("an answer closes it and a withdrawal does, both kept (the last CLOSED_KEPT closed), the task's close too", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		// Its member, stopped: the loop's words about it go to the member.
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const asked = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, option: "進める" },
			taskId: task.id,
			title: "進めるか",
			markdown: BODY,
			options: ["進める", "止める"],
		});
		await run.service.answers.give(asked.id, "止める");
		await tick();
		expect(
			run.service.escalations
				.all()
				.map((one) => [one.id, escalationState(one)]),
		).toEqual([[asked.id, "answered"]]);
		// The leader's turn on the answer over: the next is shown.
		run.routerDone();
		const withdrawn = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "取り下げるもの",
			markdown: BODY,
		});
		run.service.escalations.withdraw(withdrawn.id, "要らなくなった", {
			who: "leader",
		});
		// Kept, to be raised again (escalation reraise) or shown; nothing
		// pending.
		const states = () =>
			run.service.escalations
				.all()
				.map((one) => [one.id, escalationState(one)]);
		expect(states()).toEqual([
			[asked.id, "answered"],
			[withdrawn.id, "withdrawn"],
		]);
		closeInStore(run, task.id);
		expect(states()).toEqual([
			[asked.id, "answered"],
			[withdrawn.id, "withdrawn"],
		]);
		// A late answer changes nothing.
		await run.service.answers.give(asked.id, "進める");
		expect(run.service.escalations.byId(asked.id)?.answer?.markdown).toBe(
			"止める",
		);
		await expect(
			run.service.answers.give(escalationId(99), "はい"),
		).rejects.toThrow(/!99 はありません/u);
	});

	it("a leader's answer for the master is marked as the leader's", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const asked = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "期限を月曜にする",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answers.answerFor(asked.id, "はい", {
			agentId: anAgentId("handler-1"),
			reason: "前の答えから",
		});
		// Answered, by the leader turn (kept, closed): nothing pending.
		expect(run.service.escalations.all().filter(isPending)).toEqual([]);
		expect(
			run.service.board
				.taskWire(run.store.task(task.id)!)
				.escalations.map((one) => [one.state, one.answer?.by?.agentId]),
		).toEqual([["answered", "handler-1"]]);
	});
});

describe("an escalation is read when DevHub acts, not when it decided", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const nagsTo = (run: ReturnType<typeof world>) =>
		run.to.filter(
			(one) =>
				one.agent === WORKER &&
				one.text.includes("エスカレーションが出ていません"),
		);
	const report = (run: ReturnType<typeof world>, taskId: TaskId) =>
		run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId,
			title: "待っているもの",
			markdown: BODY,
			agentId: WORKER,
		});

	it("a no_progress decided before the member escalated is dropped when its turn comes behind max_running, not sent", async () => {
		const run = world({ maxRunning: 1 });
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, [OTHER], "primary");
		run.status(OTHER, "working");
		const task = run.service.tasks.newTask({ title: "止まる" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.observe();
		await settle();
		expect(nagsTo(run)).toEqual([]);
		const one = report(run, task.id);
		expect(escalationState(one)).toBe("screening");
		run.status(OTHER, "idle");
		await settle();
		run.later(1_000);
		await settle();
		expect(nagsTo(run)).toEqual([]);
		expect(
			run.logs.some(
				(line) => line.includes("event to") && line.includes("dropped"),
			),
		).toBe(true);
	});

	it("a screening sent to the router, its turn never seen at work, is sent again, and never seen again goes to the person as it is; the re-check withdraws it; so does one the router is at", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const one = report(run, task.id);
		await tick();
		run.later(1_000);
		await settle();
		run.later(10 * 60_000);
		await settle();
		expect(failures(run, task.id)).toEqual([["leader_turn", 1]]);
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"screening",
		);
		run.later(RETRY_AFTER_MS[0]!);
		await settle();
		run.later(11 * 60_000);
		await settle();
		// Nobody judges it: on the board, saying so, and no report beside it.
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
		expect(
			run.service.escalations.byId(one.id)!.screening?.released,
		).toMatchObject({
			by: "devhub",
			reason: SCREENING_STALLED_NOTE,
		});
		expect(failures(run, task.id)).toEqual([]);
		expect(run.service.troubles.all()).toEqual([]);
		run.later(2 * 60_000);
		await settle();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
		run.service.escalations.recheck();
		await settle();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
		const busy = world();
		const other = busy.service.tasks.newTask({ title: "別件" });
		busy.service.tasks.bindTask(other.id, [WORKER], "primary");
		const two = report(busy, other.id);
		await tick();
		busy.later(1_000);
		await settle();
		busy.status(ORCH, "working");
		await tick();
		busy.later(61 * 60_000);
		await tick();
		busy.service.escalations.recheck();
		await settle();
		// No turn keeps it from the re-check: its verdict, if one comes, finds
		// it withdrawn and its member told to look again.
		expect(escalationState(busy.service.escalations.byId(two.id)!)).toBe(
			"withdrawn",
		);
	});

	it("the re-check: a screening waiting for a leader slot is withdrawn all the same", async () => {
		const started: AgentId[] = [];
		const run: ReturnType<typeof world> = world({
			forks: {
				problem: () => undefined,
				start: () => {
					const id = anAgentId(`f${String(started.length)}${"0".repeat(30)}`);
					started.push(id);
					run.agents.push({
						id,
						name: "fork",
						workspaceId: "w",
						status: "idle",
						close: "idle",
						presentation: "gui",
						// Its first response is in at once: the forks after it
						// need not wait for it (`ForkPool`, one first).
						cacheWrittenAt: run.clock.now,
					});
					return Promise.resolve(id);
				},
				finished: () => new Promise<ForkTurn>(() => undefined),
				close: () => undefined,
			},
		});
		for (const title of ["A", "B", "C", "D"])
			run.service.events.dispatch({ type: "custom.work", text: title });
		await settle();
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		const one = report(run, task.id);
		run.service.observe();
		await settle();
		expect(started).toHaveLength(FORK_CAP);
		run.service.escalations.recheck();
		await settle();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
		// A verdict that comes after is refused, saying the re-check withdrew it.
		expect(() =>
			run.service.escalations.screen(one.id, {
				by: "leader-1",
				reason: "遅れた判定",
			}),
		).toThrow(
			new RegExp(
				`^!${String(one.id)} はマスターの再確認 \\(${RECHECK_NOTE}\\) で取り下げ.*escalation reraise ${String(one.id)}`,
				"u",
			),
		);
	});
});

describe("the scenarios (docs/orchestrator.md, 「Raising one: a draft」, 「Escalations and running members」)", () => {
	const PERMISSION = {
		request: "r1",
		what: "コマンド:\n\n```sh\nrm -rf build\n```",
		choices: [
			{ id: "allow", label: "Allow once", tone: "allow", takesText: false },
			{ id: "deny", label: "Deny", tone: "deny", takesText: true },
		],
	} as const satisfies PermissionAsk;
	/**
	 * A task with its member at work, the world's drafts left as drafts.
	 * `off`: nothing nags the member (a nag starts it running).
	 */
	const setup = (mode?: "off") => {
		const run = world({
			managed: true,
			drafts: true,
			...(mode === undefined ? {} : { mode }),
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		const draft = (title = "X に連絡してよいか") =>
			run.service.escalations.raise({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title,
				markdown: BODY,
				agentId: WORKER,
				raisedBy: WORKER,
			});
		const state = (id: EscalationId) =>
			escalationState(run.service.escalations.byId(id)!);
		const prompt = (on: boolean) => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
			};
			if (on) agent.permission = PERMISSION;
			else delete agent.permission;
			run.status(WORKER, on ? "waiting" : "working");
		};
		// The leader's turn on what it was given runs and ends.
		const leaderTurn = () => {
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
		};
		return { run, task, draft, state, prompt, leaderTurn };
	};

	it("1. raised → a draft → its raiser stops → shown", () => {
		const { run, draft, state } = setup();
		const one = draft();
		run.service.observe();
		expect(state(one.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(one.id)).toBe("screening");
	});

	it("2. a second raise is another draft, never refused → the first amended → shown as amended, one at a time", () => {
		const { run, draft, state } = setup();
		const one = draft();
		const two = draft("もう一件");
		expect(two.id).not.toBe(one.id);
		expect(state(two.id)).toBe("draft");
		run.service.escalations.editEscalation(
			one.id,
			{ title: "X と Y に連絡してよいか" },
			WORKER,
		);
		run.status(WORKER, "idle");
		expect(state(one.id)).toBe("screening");
		expect(run.service.escalations.byId(one.id)?.title).toBe(
			"X と Y に連絡してよいか",
		);
		expect(state(two.id)).toBe("draft");
	});

	it("3a. a draft, then a permission prompt: the prompt is shown at once → answered → the agent resumes → stops → the draft is shown", async () => {
		const { run, draft, state, prompt, leaderTurn } = setup();
		const one = draft();
		prompt(true);
		const asked = escalationsShown(run.service).find(
			(each) => each.subject?.startsWith("permission ") === true,
		)!;
		expect(asked.state).toBe("open");
		expect(state(one.id)).toBe("draft");
		await run.service.answers.give(asked.id, "Allow once", "Allow once");
		leaderTurn();
		expect(state(one.id)).toBe("draft");
		// The leader answered the CLI: the agent resumes, then stops.
		prompt(false);
		run.service.observe();
		expect(state(one.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(one.id)).toBe("screening");
	});

	it("3b. a draft, then a blocking trouble as the member stops: the report stands at once, the draft held under it → closed → the draft is shown, its raiser stopped", () => {
		const { run, task, draft, state } = setup();
		const one = draft();
		run.setStatus(WORKER, "idle");
		// A failure is a trouble now (principle 3), blocking the task.
		const failure = run.service.troubles.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "DevHub の不具合",
			markdown: "後片付けに失敗した",
			origin: "leader",
		});
		// The leader's review of the report, a turn of its own, over.
		run.routerDone();
		run.service.observe();
		expect(troubleOpen(run.service.troubles.trouble(failure.id)!)).toBe(true);
		expect(state(one.id)).toBe("draft");
		run.later(61_000);
		expect(state(one.id)).toBe("draft");
		// Nothing outranks it any more and its raiser is stopped: shown.
		run.service.troubles.handleTrouble(failure.id, "close");
		run.service.observe();
		expect(state(one.id)).toBe("screening");
	});

	it("4. shown → news for the member → it runs → withdrawn, and its raiser told how to raise it again", async () => {
		const { run, task, draft, state } = setup();
		const one = draft();
		run.status(WORKER, "idle");
		run.service.escalations.screen(one.id, {
			by: ORCH,
			reason: "人にしかできない",
		});
		expect(state(one.id)).toBe("open");
		run.service.memberWords.instruct(task.id, "先に README を直して");
		// Sent, not run on yet: it stands.
		expect(state(one.id)).toBe("open");
		run.status(WORKER, "working");
		expect(state(one.id)).toBe("withdrawn");
		// Told after the turn it runs, by the task's instruction (durable).
		await new Promise((resolve) => setImmediate(resolve));
		run.status(WORKER, "idle");
		run.later(1_000);
		expect(
			run.to.some(
				(each) =>
					each.agent === WORKER &&
					each.text.includes(`escalation reraise ${String(one.id)}`),
			),
		).toBe(true);
	});

	it("5. a re-raise → a draft → shown once the member stops", async () => {
		const { run, task, draft, state, leaderTurn } = setup();
		const one = draft();
		run.status(WORKER, "idle");
		run.service.memberWords.instruct(task.id, "先に README を直して");
		await new Promise((resolve) => setImmediate(resolve));
		// The member at the words: withdrawn, and told how to raise it
		// again (queued behind its turn), which it does; then stopped.
		run.status(WORKER, "working");
		expect(state(one.id)).toBe("withdrawn");
		const again = run.service.escalations.reraiseEscalation(one.id, WORKER);
		await new Promise((resolve) => setImmediate(resolve));
		run.service.observe();
		expect(state(again.id)).toBe("draft");
		// The leader's screening turn on the first is over too.
		leaderTurn();
		expect(state(again.id)).toBe("draft");
		run.status(WORKER, "idle");
		expect(state(again.id)).toBe("screening");
	});

	it("6. a leader's draft is not shown while the member runs, even with the leader stopped", () => {
		const { run, task, state } = setup("off");
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "鍵が要る",
			markdown: BODY,
			raisedBy: ORCH,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(61_000);
			run.service.observe();
		}
		expect(state(one.id)).toBe("draft");
		run.status(WORKER, "idle");
		// Shown: to the screener on its way to the master (which waits while
		// off, as every screening does).
		expect(state(one.id)).toBe("screening");
	});

	it("a draft raised by a leader's fork waits while the fork works, and is shown once it is gone (a gone raiser has stopped)", () => {
		const { run, task, state } = setup("off");
		const FORK = anAgentId("f0f0f0f0-0000-4000-8000-000000000000");
		run.agents.push({
			...run.agents.find((one) => one.id === ORCH)!,
			id: FORK,
			name: "fork",
			status: "working",
		});
		run.status(WORKER, "idle");
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "鍵が要る",
			markdown: BODY,
			raisedBy: FORK,
		});
		run.later(61_000);
		run.service.observe();
		expect(state(one.id)).toBe("draft");
		run.agents.splice(
			run.agents.findIndex((each) => each.id === FORK),
			1,
		);
		run.service.observe();
		expect(state(one.id)).toBe("screening");
	});

	it("7. a permission prompt while a proceed is shown takes the task: the proceed goes back to its draft, held under it — never beside it; the member resuming withdraws both", () => {
		const { run, task, state, prompt } = setup("off");
		run.status(WORKER, "idle");
		const proceed = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "公開してよいか",
			markdown: BODY,
			raisedBy: ORCH,
		});
		run.service.observe();
		// Shown: in screening (which waits while off).
		expect(state(proceed.id)).toBe("screening");
		prompt(true);
		const shown = escalationsShown(run.service).filter(
			(one) => one.taskId === task.id && one.state === "open",
		);
		expect(shown.map((one) => [one.kind, one.subject])).toEqual([
			["question", `permission agent=${WORKER} request=r1`],
		]);
		expect(state(proceed.id)).toBe("draft");
		expect(run.service.escalations.byId(proceed.id)?.draft?.held).toEqual({
			at: expect.any(Number) as unknown,
			under: { kind: "escalation", id: shown[0]!.id },
		});
		// Answered in the conversation: the member runs, so both are
		// withdrawn (the held proceed as it would have been shown).
		prompt(false);
		run.service.observe();
		expect(state(proceed.id)).toBe("withdrawn");
		expect(state(shown[0]!.id)).toBe("withdrawn");
	});

	it("7b. the prompt's escalation over with its member still (its prompt read gone), the held question is shown again as it was, by the draft's promotion", () => {
		const { run, task, state, prompt } = setup("off");
		run.status(WORKER, "idle");
		const proceed = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "公開してよいか",
			markdown: BODY,
			raisedBy: ORCH,
		});
		run.service.observe();
		prompt(true);
		const live = escalationsShown(run.service).find(
			(one) => one.taskId === task.id && one.state === "open",
		)!;
		expect(state(proceed.id)).toBe("draft");
		// The prompt gone in its CLI (the member stopped there, not running):
		// what stood for it goes with it (principle 1), and nothing stands
		// on the task.
		const agent = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		delete agent.permission;
		run.status(WORKER, "idle");
		run.service.observe();
		expect(state(live.id)).toBe("withdrawn");
		expect(run.service.escalations.byId(live.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(state(proceed.id)).toBe("screening");
		expect(run.service.escalations.byId(proceed.id)?.draft).toBeUndefined();
		expect(
			escalationsShown(run.service)
				.filter(
					(one) =>
						one.taskId === task.id &&
						(one.state === "open" || one.state === "screening"),
				)
				.map((one) => one.id),
		).toEqual([proceed.id]);
	});

	it("7c. two members' prompts on one task: the later waits held under the earlier, never beside it, and is shown once the earlier is over", () => {
		const { run, task, state } = setup("off");
		const OTHER = anAgentId("99999999-1111-4000-8000-000000000000");
		run.agents.push({
			id: OTHER,
			name: "other",
			workspaceId: "w-other",
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.tasks.bindTask(task.id, [OTHER], "secondary");
		const ask = (id: string, request: string) => {
			const agent = run.agents.find((one) => one.id === id) as {
				permission?: unknown;
			};
			agent.permission = { ...PERMISSION, request };
			run.status(id, "waiting");
		};
		ask(WORKER, "r1");
		ask(OTHER, "r2");
		run.service.observe();
		const onTask = run.service.escalations
			.all()
			.filter((one) => one.taskId === task.id);
		const open = onTask.filter((one) => state(one.id) === "open");
		const held = onTask.filter((one) => state(one.id) === "draft");
		expect(open).toHaveLength(1);
		expect(held).toHaveLength(1);
		expect(held[0]!.draft?.held?.under).toEqual({
			kind: "escalation",
			id: open[0]!.id,
		});
		expect(held[0]!.id).toBeGreaterThan(open[0]!.id);
		// Not raised again while it waits held.
		run.service.observe();
		expect(
			run.service.escalations.all().filter((one) => one.taskId === task.id),
		).toHaveLength(2);
		// The earlier one over (its prompt read gone: withdrawn with it): the
		// later is shown.
		const first = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		delete first.permission;
		run.status(WORKER, "idle");
		run.service.observe();
		expect(state(open[0]!.id)).toBe("withdrawn");
		expect(state(held[0]!.id)).toBe("open");
	});
});

describe("suppress_event: muting an event of the task (docs/orchestrator.md, 「What an agent may ask early」)", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	const PR = "https://github.com/acme/app/pull/42";
	const items = (
		head: string,
		state: "open" | "merged" = "open",
	): KnownItem[] => [
		issue({ ...knownItem(ISSUE1), title: "API整理" }),
		knownItem(PR, {
			title: "決済",
			state,
			assignedToMe: true,
			pull: pullState({ awaiting: 0, checks: "failing", head }),
		}),
	];
	const ci = (run: ReturnType<typeof world>) =>
		run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("CI が失敗しています"),
		);
	/** A task whose PR's CI fails on `abc1234`, said once to its member. */
	const failing = async () => {
		const run = world({ items: [] });
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "API整理", issue: ISSUE1 }),
			[PR],
		);
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.status(WORKER, "working");
		run.invariant.items = items("abc1234");
		run.status(WORKER, "idle");
		await settle();
		expect(ci(run)).toHaveLength(1);
		return { run, task };
	};
	/** A new failing head pushed by the member. */
	const push = async (run: ReturnType<typeof world>, head: string) => {
		run.invariant.items = items(head);
		run.service.observe();
		await settle();
		run.later(61_000);
		await settle();
	};
	const request = (taskId: TaskId) => ({
		origin: "leader" as const,
		kind: "suppress_event" as const,
		suppress: { event: "ci_failing" as const, subject: PR },
		taskId,
		title: "外部要因の CI 失敗の通知を止めたい",
		markdown: BODY,
	});
	/**
	 * Raised: its event stands, recorded, and the task waits on the master
	 * like any escalation's — nothing more is said; then shown on the board.
	 */
	const ask = async (run: ReturnType<typeof world>, taskId: TaskId) => {
		const draft = run.raiseDraft(request(taskId));
		expect(isDraft(run.service.escalations.byId(draft.id)!)).toBe(true);
		run.service.observe();
		await settle();
		expect(memberKeys(run, taskId)).toEqual([`ci_failing ${PR}@abc1234`]);
		expect(ci(run)).toHaveLength(1);
		return run.raiseShown === undefined
			? draft
			: await (async () => {
					for (let pass = 0; pass < 3; pass++) {
						if (!isDraft(run.service.escalations.byId(draft.id)!)) break;
						run.status(WORKER, "working");
						run.status(WORKER, "idle");
						await settle();
					}
					return run.service.escalations.byId(draft.id)!;
				})();
	};
	const pullOf = (run: ReturnType<typeof world>, taskId: TaskId) =>
		run.service.board.taskWire(run.store.task(taskId)!).pulls?.[0];

	it("while it waits the task waits on the master, and on 「通知を止めてよい」 the pull request's ci_failing is said no more on any head, across a restart, until it is read false once (merged)", async () => {
		const { run, task } = await failing();
		const asked = await ask(run, task.id);
		expect(asked.suppress).toEqual({ event: "ci_failing", subject: PR });
		run.service.observe();
		await settle();
		// Waiting: its row stands as observed, a new failing head is recorded
		// and not said; nothing is muted yet.
		await push(run, "def5678");
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@def5678`]);
		expect(ci(run)).toHaveLength(1);
		const shown = run.service.escalations.byId(asked.id)!;
		expect(isOpen(shown)).toBe(true);
		expect(shown.question.options).toEqual([SUPPRESS_YES, SUPPRESS_NO]);
		expect(pullOf(run, task.id)?.ciMuted).toBeUndefined();
		// Only the person mutes it.
		await expect(
			run.service.answers.answerFor(asked.id, SUPPRESS_YES, {
				agentId: ORCH,
				reason: "x",
			}),
		).rejects.toThrow(/マスターだけが選べる|答えるのはマスターだけです/u);
		await run.service.answers.give(asked.id, SUPPRESS_YES, SUPPRESS_YES);
		expect(run.store.task(task.id)?.suppressed).toEqual([
			{
				event: "ci_failing",
				subject: PR,
				by: { kind: "escalation", id: asked.id },
				at: expect.any(Number),
			},
		]);
		expect(pullOf(run, task.id)?.ciMuted).toEqual({
			by: { kind: "escalation", id: asked.id },
		});
		await push(run, "0123456");
		expect(ci(run)).toHaveLength(1);
		// Recorded, muted: the mute ends only on its condition read false.
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@0123456`]);
		// Raised again while muted: raised, the pre-check saying so.
		const twice = run.raiseDraft(request(task.id));
		expect(run.service.escalations.byId(twice.id)?.checks).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/はすでに止めてあります/u),
			]),
		);
		run.service.escalations.withdraw(twice.id, "止めてあった", {
			who: "leader",
		});
		// A restart reads it back: still not said.
		const again = world({
			items: items("89abcde"),
			store: readBack(run),
			start: run.clock.now,
		});
		again.status(WORKER, "idle");
		for (let pass = 0; pass < 3; pass++) {
			again.later(61_000);
			await settle();
		}
		expect(ci(again)).toEqual([]);
		expect(memberKeys(again, task.id)).toEqual([`ci_failing ${PR}@89abcde`]);
		// The pull request merged: the mute goes with it.
		again.invariant.items = items("89abcde", "merged");
		again.later(61_000);
		await settle();
		expect(again.store.task(task.id)?.suppressed).toBeUndefined();
	});

	it("stands while its member works on: not withdrawn by the member running, nothing more said, until its pull request is merged", async () => {
		const { run, task } = await failing();
		const asked = await ask(run, task.id);
		expect(isOpen(run.service.escalations.byId(asked.id)!)).toBe(true);
		// The member moves on (other work, other news) and pushes new heads.
		for (const head of ["def5678", "0123456"]) {
			run.status(WORKER, "working");
			run.invariant.items = items(head);
			run.service.observe();
			await settle();
			run.status(WORKER, "idle");
			await settle();
			run.later(61_000);
			await settle();
		}
		const still = run.service.escalations.byId(asked.id)!;
		expect(still.withdrawn).toBeUndefined();
		expect(isOpen(still)).toBe(true);
		expect(still.taskId).toBe(task.id);
		expect(ci(run)).toHaveLength(1);
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@0123456`]);
		expect(pullOf(run, task.id)?.ciMuted).toBeUndefined();
		// It ends with its pull request: merged, it is withdrawn.
		run.invariant.items = items("0123456", "merged");
		run.later(61_000);
		await settle();
		// Its event read false: what it asked to mute stands no more.
		expect(run.service.escalations.byId(asked.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(run.store.task(task.id)?.suppressed).toBeUndefined();
	});

	it("any other answer ends the wait: a CI still failing goes on up its ladder, on the same head", async () => {
		const { run, task } = await failing();
		const asked = await ask(run, task.id);
		await run.service.answers.give(asked.id, SUPPRESS_NO, SUPPRESS_NO);
		expect(run.store.task(task.id)?.suppressed).toBeUndefined();
		// Its row stood all along, told to the member once.
		const ciRows = () =>
			forMemberOf(run, task.id).filter((one) => one.kind === "ci_failing");
		expect(
			ciRows().map((one) => [one.marks, one.rungs?.map((rung) => rung.to)]),
		).toEqual([[`${PR}@abc1234`, ["member"]]]);
		// Once the leader's turn on the answer is over, the ladder's next
		// rung: the leader's audit, not the member told again.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		for (let pass = 0; pass < 3; pass++) {
			run.later(61_000);
			await settle();
		}
		expect(ci(run)).toHaveLength(1);
		expect(run.to.at(-1)?.text).toContain("[member_ignored]");
		// Counted once the leader's turn carrying it is over.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		await settle();
		expect(ciRows()[0]!.rungs?.map((rung) => rung.to)).toEqual([
			"member",
			"leader",
		]);
		expect(pullOf(run, task.id)?.ciMuted).toBeUndefined();
	});

	it("is raised for an event that does not stand on the task and for a pull request not the task's, each said as a pre-check; refused only when malformed", async () => {
		const { run, task } = await failing();
		const notStanding = run.raiseDraft({
			origin: "leader",
			kind: "suppress_event",
			suppress: {
				event: "review_comments" as "ci_failing",
				subject: PR,
			},
			taskId: task.id,
			title: "レビューの通知を止めたい",
			markdown: BODY,
		});
		expect(notStanding.checks).toEqual([
			expect.stringMatching(/はいま %\d+ で知らせていません/u),
		]);
		run.service.escalations.withdraw(notStanding.id, "通知が違った", {
			who: "leader",
		});
		const otherPull = run.raiseDraft({
			origin: "leader",
			kind: "suppress_event",
			suppress: {
				event: "ci_failing",
				subject: "https://github.com/acme/app/pull/99",
			},
			taskId: task.id,
			title: "よその PR",
			markdown: BODY,
		});
		expect(otherPull.checks).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/pull\/99 は %\d+ の PR ではありません/u),
			]),
		);
		run.service.escalations.withdraw(otherPull.id, "PR が違った", {
			who: "leader",
		});
		expect(() =>
			run.service.escalations.raise({
				origin: "leader",
				kind: "suppress_event",
				taskId: task.id,
				title: "何も言わない",
				markdown: BODY,
			}),
		).toThrow(/^イベントの消音には --event/u);
		expect(() =>
			run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				suppress: { event: "ci_failing", subject: PR },
				taskId: task.id,
				title: "別の種類",
				markdown: BODY,
			}),
		).toThrow(
			/^消音するイベント \(--event、--pr\) を付けると、そのイベントの消音のエスカレーションになります/u,
		);
		// Nothing was held: the failing CI's row stands.
		expect(memberKeys(run, task.id)).toEqual([`ci_failing ${PR}@abc1234`]);
	});
});
