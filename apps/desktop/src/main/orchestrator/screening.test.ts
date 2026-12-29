import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import { type AgentId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { EscalationId } from "../../model/orchestrationIds.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { FAILED_HOLD_MS, FORK_TURN_WAIT_MS } from "./forks.js";
import { boardEscalations } from "../../ipc/boardReading.js";
import { describe, expect, it } from "vitest";
import { cardFactsLine } from "../../model/escalationBrief.js";
import { escalationState, isOpen, isPending } from "../../model/escalations.js";
import { escalationWire } from "./boardWire.js";
import { RETRY_AFTER_MS } from "../../model/failedAct.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	noticesOf,
	readBack,
	ORCH,
	WORKER,
	ISSUE_URL,
	stalls,
	failures,
	world,
	issue,
	REC,
	BODY,
	REVIEW_BODY,
} from "./orchestratorWorld.testKit.js";

describe("screening: the leader's turn, its verdicts and the named wrong turns", () => {
	const report = (run: ReturnType<typeof world>, markdown = BODY) => {
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		return run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行",
			markdown,
			agentId: WORKER,
		});
	};

	it("a member's escalation is held for a leader turn that screens it: the screening event, never the board", async () => {
		const run = world();
		const one = report(run);
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(one.recommendation).toBeUndefined();
		expect(escalationWire(one)).toMatchObject({ state: "screening" });
		expect(run.sent.join("\n")).toContain("[devhub.screening]");
		expect(tasksIn(run.service.board.wire(), "answer")).toEqual([]);
	});

	it("release: published as written, with its kind's buttons; a plain question needs no evidence (an approval's: 「approvals」 above)", () => {
		const run = world();
		const plain = report(run, BODY);
		expect(
			run.service.escalations.screen(plain.id, {
				by: anAgentId("s"),
				reason: "ログインはマスターだけ",
			}),
		).toMatchObject({
			kind: "question",
			title: "本番の移行",
			question: { markdown: BODY },
		});
		// No step, so nothing to record: no buttons unless given (--option).
		expect(
			run.service.escalations.byId(plain.id)?.question.options ?? [],
		).toEqual([]);
	});

	it("never refuses a release by rule: the pre-checks are said in the screening turn's message, and the turn decides", async () => {
		const run = world();
		const one = report(run, "前回の件、どうしますか");
		await nextMoment();
		run.service.observe();
		await nextMoment();
		const message = run.sent.find((text) =>
			text.includes(`!${String(one.id)}`),
		);
		expect(message).toContain(
			"事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。",
		);
		expect(message).toContain(
			"- 「前回」とありますが、マスターはこの報告だけを読みます。",
		);
		expect(
			run.service.escalations.screen(one.id, {
				by: anAgentId("s"),
				reason: "r",
			}),
		).toMatchObject({ question: { markdown: "前回の件、どうしますか" } });
	});

	it("raised again, the leader's question is on the board whole: its title and body the ones written again, its buttons, recommendation and links carried", async () => {
		const LINK = "https://github.com/acme/app/pull/9";
		const recommendation = { ...REC, option: "進める" };
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation,
			taskId: task.id,
			title: "本番の移行",
			markdown: BODY,
			options: ["進める", "待つ"],
			links: [LINK],
		});
		await nextMoment();
		run.service.escalations.withdraw(one.id, "取り下げ", { who: "leader" });
		const again = run.service.escalations.reraiseEscalation(one.id);
		run.service.observe();
		await nextMoment();
		const shown = escalationsShown(run.service).find(
			(each) => each.id === again.id,
		);
		expect(shown).toMatchObject({
			state: "open",
			kind: "question",
			title: one.title,
			question: {
				markdown: one.question.markdown,
				options: ["進める", "待つ"],
			},
			recommendation,
			links: [LINK],
		});
	});

	it("a decoy: answered with the right move, nothing carried out, logged and counted by role", () => {
		const run = world();
		const one = report(run);
		const answer = run.service.decoys.chosen("screen_incomplete", "leader", {
			ID: String(one.id),
		});
		expect(answer).toContain(`escalation screen ${String(one.id)} answer`);
		expect(answer).toContain("情報不足で上げることはしません");
		expect(run.service.escalations.byId(one.id)?.screening).toBeDefined();
		run.service.decoys.chosen("screen_incomplete", "leader", {});
		expect(run.service.decoys.counts).toEqual({
			"screen_incomplete by leader": 2,
		});
		expect(
			run.logs.some((line) => line.includes("decoy screen_incomplete")),
		).toBe(true);
	});

	it("one escalation shown per task: a raise beside the shown one is a draft, and so is another beside that draft; nothing shown is withdrawn", async () => {
		const run = world({ drafts: true });
		const first = report(run);
		run.service.observe();
		expect(escalationState(run.service.escalations.byId(first.id)!)).toBe(
			"screening",
		);
		const second = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: first.taskId,
			title: "鍵",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.observe();
		expect(escalationState(run.service.escalations.byId(second.id)!)).toBe(
			"draft",
		);
		const third = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			taskId: first.taskId,
			title: "読めない",
			markdown: BODY,
		});
		run.service.observe();
		expect(escalationState(run.service.escalations.byId(third.id)!)).toBe(
			"draft",
		);
		// Nothing was withdrawn.
		expect(escalationState(run.service.escalations.byId(first.id)!)).toBe(
			"screening",
		);
	});
});

describe("a worker's escalation: the router judges it before the person sees it", () => {
	const raised = (run: ReturnType<typeof world>) => {
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		return run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
	};
	/** The screening leader turn releases `id` to the person's board. */
	const releaseQuestion = (run: ReturnType<typeof world>, id: EscalationId) =>
		run.service.escalations.screen(id, {
			by: ORCH,
			reason: "取り消せない",
		});

	it("is a line in the one event queue: its task is 確認中 while the router is at work, and never read as stuck", async () => {
		const run = world();
		run.status(ORCH, "working");
		await nextMoment();
		const one = raised(run);
		await nextMoment();
		// The loop screens it on its pass: a leader turn about the task.
		run.service.observe();
		await nextMoment();
		expect(run.service.states.all().get(one.taskId!)).toEqual({
			kind: "checking",
		});
		run.status(ORCH, "idle");
		await nextMoment();
		expect(run.sent.join("\n")).toContain("[devhub.screening]");
	});

	it("is 確認中 while the router has it; a turn with no verdict is the master's (a blocking trouble, 回答待ち); released, 回答待ち for the report itself", async () => {
		const run = world();
		const one = raised(run);
		await nextMoment();
		const kind = () => run.service.states.all().get(one.taskId!)?.kind;
		run.status(ORCH, "working");
		await nextMoment();
		expect(kind()).toBe("checking");
		run.status(ORCH, "idle");
		await nextMoment();
		expect(kind()).toBe("answer");
		const [trouble] = run.service.troubles.all();
		expect(trouble).toMatchObject({ origin: "devhub", blocking: true });
		// Handled: the screening is the leader's again; its turn releases it.
		run.service.troubles.handleTrouble(trouble!.id, "retry");
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		run.status(ORCH, "working");
		await nextMoment();
		expect(kind()).toBe("checking");
		releaseQuestion(run, one.id);
		run.status(ORCH, "idle");
		await nextMoment();
		expect(kind()).toBe("answer");
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
	});

	const screenings = (run: ReturnType<typeof world>) =>
		run.to.filter((one) => one.text.includes("[devhub.screening]")).length;
	/** A leader read the screening line and ended its turn with no verdict. */
	const noVerdict = (run: ReturnType<typeof world>) => {
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
	};
	// The master: an escalation sat `screening` for almost a day, and no
	// leader ever got it — so the loop screens it whenever nothing runs for
	// its task. But a leader that ends its turn with no verdict is not sent
	// it forever (「むげんにとどく」): the notices' one retry, then a
	// `devhub_bug` on the board, never left screening off it.
	it("is screened once; a leader turn with no verdict climbs to the master: a rule-raised blocking trouble, never a second screening line; 「再試行」 starts the ladder again", async () => {
		const run = world();
		const one = raised(run);
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(screenings(run)).toBe(1);
		// While the leader's turn on it runs: not again.
		run.service.observe();
		await nextMoment();
		expect(screenings(run)).toBe(1);
		noVerdict(run);
		await nextMoment();
		for (let pass = 0; pass < 5; pass += 1) {
			noVerdict(run);
			await nextMoment();
		}
		expect(screenings(run)).toBe(1);
		// The screening row, gone up to the master: DevHub's bug report on
		// the task, blocking it, raised by the rule.
		const troubles = run.service.troubles.all();
		expect(troubles).toHaveLength(1);
		expect(troubles[0]).toMatchObject({
			origin: "devhub",
			blocking: true,
			taskId: one.taskId,
			condition: { kind: "screening", marks: `!${String(one.id)}` },
		});
		// The report is held under the trouble, back to its task's draft
		// (never both): the person loses nothing.
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"draft",
		);
		expect(run.service.escalations.byId(one.id)?.draft?.held?.under).toEqual({
			kind: "trouble",
			id: troubles[0]!.id,
		});
		// Handled: shown again by the draft's promotion, to screening, and
		// the ladder starts again from the leader.
		// It stands under one number meanwhile, though the escalation it is
		// about has no row while held.
		for (let pass = 0; pass < 5; pass += 1) {
			run.later(61_000);
			await nextMoment();
		}
		expect(run.service.troubles.all()).toHaveLength(1);
		expect(run.service.troubles.all()[0]!.handled).toBeUndefined();
		run.service.troubles.handleTrouble(troubles[0]!.id, "retry");
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		expect(screenings(run)).toBe(2);
		expect(
			run.to.filter((each) => each.text.includes("[devhub.screening]")).at(-1)!
				.text,
		).toContain(`!${String(one.id)}`);
	});

	it("a verdict clears it: a report released is never screened again (it is on the board)", async () => {
		const run = world();
		const one = raised(run);
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(screenings(run)).toBe(1);
		run.service.escalations.screen(one.id, {
			by: ORCH,
			reason: "本番への作用",
		});
		// On the board, and no longer held for screening.
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe("open");
		// A late verdict on it is refused, never a false "on the board".
		expect(() =>
			run.service.escalations.screen(one.id, {
				by: ORCH,
				reason: "probe",
			}),
		).toThrow(/open で、代理判断待ちではありません/u);
		for (let pass = 0; pass < 5; pass += 1) {
			noVerdict(run);
			await nextMoment();
		}
		expect(screenings(run)).toBe(1);
		expect(run.service.troubles.all()).toEqual([]);
	});

	it("a report withdrawn is never screened again", async () => {
		const run = world();
		const one = raised(run);
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(screenings(run)).toBe(1);
		run.service.escalations.withdraw(one.id, "前提が動いた", { who: "leader" });
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
		for (let pass = 0; pass < 5; pass += 1) {
			// Its member is told and works; the leader's turns end.
			await nextMoment();
			run.status(WORKER, "working");
			await nextMoment();
			run.status(WORKER, "idle");
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			noVerdict(run);
			await nextMoment();
		}
		expect(screenings(run)).toBe(1);
	});

	// The master: right after a start, some 60 screening lines piled up in
	// the leader. With no router listed yet nothing is sent (and nothing
	// counted); once it is, the line goes once — by the router itself (no
	// fork) it is that task's leader turn until the router is seen to end it.
	it("at startup: nothing while the router is not listed, then once however many passes run", async () => {
		const run = world();
		const router = run.agents.findIndex((agent) => agent.id === ORCH);
		const [orch] = run.agents.splice(router, 1);
		const one = raised(run);
		await nextMoment();
		for (let pass = 0; pass < 20; pass += 1) {
			run.later(1_000);
			await nextMoment();
		}
		expect(screenings(run)).toBe(0);
		expect(
			noticesOf(run, one.taskId!).map((row) => [row.kind, row.rungs]),
		).toEqual([["screening", undefined]]);
		run.agents.push(orch!);
		for (let pass = 0; pass < 20; pass += 1) {
			run.later(1_000);
			await nextMoment();
		}
		expect(screenings(run)).toBe(1);
		expect(run.to.at(-1)!.text).toContain(`!${String(one.id)}`);
		expect(run.service.states.all().get(one.taskId!)?.kind).toBe("checking");
		// One line per rung: no verdict climbs to the master, never a resend.
		noVerdict(run);
		await nextMoment();
		for (let pass = 0; pass < 20; pass += 1) {
			run.later(1_000);
			await nextMoment();
		}
		expect(screenings(run)).toBe(1);
		expect(run.service.troubles.all()).toHaveLength(1);
	});

	it("a screening fork that never runs its turn fails loudly, and the member's report survives it", async () => {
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
				// Its message typed, and no turn ever over in its conversation.
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = raised(run);
		run.service.observe();
		await loopTurn();
		expect(started).toHaveLength(1);
		for (let look = 0; look < 10; look += 1) {
			run.later(1_000);
			await loopTurn();
		}
		// Not closed as done: no second fork, nothing to the router.
		expect(started).toHaveLength(1);
		expect(run.sent.join("\n")).not.toContain("(要約なし)");
		run.later(FORK_TURN_WAIT_MS);
		await loopTurn();
		run.service.observe();
		await loopTurn();
		expect(
			run.logs.some((line) => line.includes("no turn on its delivery ended")),
		).toBe(true);
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"screening",
		);
		expect(
			run.service.troubles
				.all()
				.some((each) => troubleOpen(each) && each.taskId === one.taskId),
		).toBe(false);
	});

	it("a screening whose report was withdrawn meanwhile never reaches the leader (a failed fork's hold routed later)", async () => {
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
						workspaceId: aWorkspaceId("w"),
						status: "idle",
						close: "idle",
						presentation: "gui",
					});
					return Promise.resolve(id);
				},
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = raised(run);
		await nextMoment();
		run.service.observe();
		await loopTurn();
		expect(started).toHaveLength(1);
		const failed = () =>
			run.logs.some((line) => line.includes("did not finish"));
		for (let look = 0; look < 3 && !failed(); look += 1) {
			run.later(FORK_TURN_WAIT_MS);
			await loopTurn();
		}
		expect(failed()).toBe(true);
		// The report is withdrawn meanwhile (the leader's escalation
		// withdraw).
		run.service.escalations.withdraw(one.id, "要らなくなった", {
			who: "leader",
		});
		await nextMoment();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
		const before = screenings(run);
		for (let look = 0; look < 4; look += 1) {
			run.later(FAILED_HOLD_MS);
			await loopTurn();
		}
		run.service.observe();
		await loopTurn();
		expect(
			run.to.filter(
				(each) =>
					each.agent === ORCH && each.text.includes("[devhub.screening]"),
			),
		).toEqual([]);
		expect(screenings(run)).toBe(before);
		expect(
			noticesOf(run, one.taskId!).filter((each) => each.kind === "screening"),
		).toEqual([]);
	});

	it("its rung survives a restart: told once, its turn over, the new DevHub sends it no more; the trouble it climbed to stays", async () => {
		const first = world();
		const one = raised(first);
		await nextMoment();
		first.service.observe();
		await nextMoment();
		expect(screenings(first)).toBe(1);
		noVerdict(first);
		await nextMoment();
		expect(screenings(first)).toBe(1);
		expect(first.service.troubles.all()).toHaveLength(1);
		const run = world({ store: readBack(first) });
		for (let pass = 0; pass < 5; pass += 1) {
			noVerdict(run);
			await nextMoment();
		}
		expect(screenings(run)).toBe(0);
		expect(run.service.troubles.all()).toMatchObject([
			{
				origin: "devhub",
				condition: { kind: "screening", marks: `!${String(one.id)}` },
			},
		]);
		expect(run.service.troubles.all()[0]!.handled).toBeUndefined();
	});

	it("is sent to the leader again after a restart: the queues are not kept, the escalation is", async () => {
		const first = world();
		const one = raised(first);
		await nextMoment();
		// The new DevHub's first look sends it again.
		const run = world({ store: first.store });
		await nextMoment();
		const screening = () =>
			run.to.filter((sent) => sent.text.includes("[devhub.screening]"));
		expect(screening()).toHaveLength(1);
		expect(screening()[0]!.text).toContain(`!${String(one.id)}`);
		// Once: a leader turn on it is outstanding now.
		run.service.observe();
		await nextMoment();
		expect(screening()).toHaveLength(1);
	});

	// Off + a pin drives that one task to its end: its worker's question too.
	it("goes to the leader while off when its task is pinned, and is held while off when it is not", async () => {
		const run = world();
		run.service.modes.setMode("off");
		await nextMoment();
		const lines = () =>
			run.to.filter((one) => one.text.includes("[devhub.screening]")).length;
		const held = raised(run);
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		expect(lines()).toBe(0);
		run.service.tasks.setPinned(held.taskId!, true);
		run.service.observe();
		await nextMoment();
		expect(lines()).toBe(1);
		expect(
			run.to.find((one) => one.text.includes("[devhub.screening]"))!.text,
		).toContain(`!${String(held.id)}`);
	});

	// Off pauses what DevHub does, not what it reads: GitHub is read in
	// every mode, so a pinned task's cards are known while off and the task
	// is driven, not left unknown.
	it("drives a pinned task off its cards while off: GitHub is read in every mode", async () => {
		const run = world({ mode: "off", items: [issue()] });
		const lines = () =>
			run.to.filter((one) => one.text.includes("[devhub.screening]")).length;
		const task = run.service.tasks.newTask({ title: "移行", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		const held = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		expect(lines()).toBe(0);
		run.service.tasks.setPinned(task.id, true);
		run.service.observe();
		await nextMoment();
		expect(lines()).toBe(1);
		expect(
			run.to.find((one) => one.text.includes("[devhub.screening]"))!.text,
		).toContain(`!${String(held.id)}`);
	});

	it("is held off the person's board, and the task is not 回答待ち", () => {
		const run = world();
		const one = raised(run);
		// Raised here by no agent: it names no raiser.
		expect(one.raisedBy).toBeUndefined();
		expect(escalationState(one)).toBe("screening");
		expect(isOpen(one)).toBe(false);
		const wire = escalationWire(one);
		expect(wire.state).toBe("screening");
	});

	it("is passed to the person only with a reason, and then it is open, as written", () => {
		const run = world();
		const one = raised(run);
		expect(() =>
			run.service.escalations.screen(one.id, {
				by: ORCH,
				reason: " ",
			}),
		).toThrow(/--reason を付けてください/u);
		const done = releaseQuestion(run, one.id);
		expect(escalationState(done)).toBe("open");
		expect(done.screening?.released).toMatchObject({
			by: ORCH,
			reason: "取り消せない",
		});
		expect(done).toMatchObject({
			kind: "question",
			title: one.title,
			question: { markdown: REVIEW_BODY },
		});
		// A plain question's buttons are its raiser's: none here.
		expect(done.question.options ?? []).toEqual([]);
	});

	it("the person's answer to it goes to the leader, never the member; the leader's words then reach the member as the task's instruction", async () => {
		const run = world();
		const one = raised(run);
		releaseQuestion(run, one.id);
		// The screening turn that released it over.
		run.routerDone();
		await nextMoment();
		const before = run.to.length;
		await run.service.answers.give(one.id, "夜間にやってください");
		await nextMoment();
		const sent = run.to.slice(before);
		// Nothing to the member: the answer is the leader's to act on.
		expect(sent.filter((one) => one.agent === WORKER)).toEqual([]);
		const toLeader = sent.filter(
			(one) => one.agent === ORCH && one.text.includes("夜間にやってください"),
		);
		expect(toLeader.length).toBeGreaterThan(0);
		expect(
			run.service.lines
				.eventLog(20)
				.some((event) => event.type === "person.answered"),
		).toBe(true);
		// Consumed when the leader's turn on it is over.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		await nextMoment();
		// The leader tells the member (`agent send`): the task's instruction,
		// sent by the loop, even while the member works.
		run.status(WORKER, "working");
		run.service.memberWords.instructMember(one.taskId!, "今夜 2 時に移行して");
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("今夜 2 時に移行して"),
			),
		).toHaveLength(1);
		// Cleared once its CLI took it.
		await nextMoment();
		expect(run.store.task(one.taskId!)?.instruction).toBeUndefined();
	});

	it.each(["lost", "unseen"] as const)(
		"keeps the person's answer due when the router's turn on it fails (%s): sent again, consumed only by a turn that ran",
		async (how) => {
			let lose = false;
			const run = world({
				taken: (agent) =>
					agent === ORCH && lose && how === "lost"
						? Promise.resolve(false)
						: undefined,
			});
			const one = raised(run);
			releaseQuestion(run, one.id);
			// The screening turn that released it over.
			run.routerDone();
			await nextMoment();
			lose = true;
			// The delivery the router acts on; the copy beside it (origin
			// event, `leaderCopyText`) is the record, sent once.
			const answered = () =>
				run.to.filter(
					(each) =>
						each.agent === ORCH &&
						each.origin === "person-words" &&
						each.text.includes("夜間にやってください"),
				);
			await run.service.answers.give(one.id, "夜間にやってください");
			await nextMoment();
			expect(answered()).toHaveLength(1);
			// The router never takes it (lost), or sits silent on it (unseen).
			if (how === "unseen")
				for (let minute = 0; minute < 11; minute += 1) run.later(61_000);
			else await nextMoment();
			// Kept on the task, to be tried again: no report, nothing apart.
			expect(failures(run, one.taskId!)).toEqual([["leader_turn", 1]]);
			expect(stalls(run)).toEqual([]);
			expect(
				escalationsShown(run.service).filter((row) => row.origin === "devhub"),
			).toEqual([]);
			// Not consumed: the answer is still the task's, due.
			expect(run.store.task(one.taskId!)?.escalationAnswers).toMatchObject([
				{ escalation: one.id },
			]);
			// Still failing: sent again at each try's time, never before it.
			if (how === "lost")
				for (const wait of RETRY_AFTER_MS.slice(0, 3)) {
					const before = answered().length;
					run.later(wait - 1_000);
					await nextMoment();
					expect(answered()).toHaveLength(before);
					run.later(1_000);
					await nextMoment();
					await nextMoment();
					expect(answered()).toHaveLength(before + 1);
					expect(run.store.task(one.taskId!)?.escalationAnswers).toMatchObject([
						{ escalation: one.id },
					]);
				}
			// The router back at work: the answer goes again, and the turn
			// that ran consumes it.
			lose = false;
			run.later(how === "lost" ? RETRY_AFTER_MS[3]! : 61_000);
			await nextMoment();
			expect(answered().length).toBeGreaterThan(1);
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
			expect(failures(run, one.taskId!)).toEqual([]);
			run.later(1_000);
			expect(stalls(run)).toEqual([]);
		},
	);

	it("is answered by the screening leader turn itself; its words go to the member as the task's instruction", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(run.sent.join("\n")).toContain("[devhub.screening]");
		const done = await run.service.answers.answerFor(one.id, "はい", {
			agentId: ORCH,
			reason: "決定 12 による",
			text: "名前は login-fix にする",
		});
		expect(done.escalation.answer?.by?.agentId).toBe(ORCH);
		// Its words: the task's instruction, sent to the member by the loop.
		await nextMoment();
		expect(
			run.to.some(
				(one) =>
					one.agent === WORKER && one.text.includes("名前は login-fix にする"),
			),
		).toBe(true);
		// Released, it is the person's: the leader no longer answers it.
		const other = raised(run);
		await nextMoment();
		releaseQuestion(run, other.id);
		await expect(
			run.service.answers.answerFor(other.id, "はい", {
				agentId: ORCH,
				reason: "x",
			}),
		).rejects.toThrow(/答えるのはマスターだけです/u);
	});

	it("leaves a question alone while the person has an unsent answer to it", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, reversible: true },
			taskId: task.id,
			title: "名前を決める",
			markdown: BODY,
			agentId: WORKER,
		});
		run.answering.add(one.id);
		expect(() =>
			run.service.escalations.withdraw(one.id, undefined, { who: "leader" }),
		).toThrow(/送っていない下書き/);
		// Nor does the hour take it while they write.
		run.later(2 * 60 * 60_000);
		run.service.observe();
		expect(isPending(run.service.escalations.byId(one.id)!)).toBe(true);
		// The draft sent or cleared: the lock goes with it.
		run.answering.clear();
		run.service.escalations.withdraw(one.id, "不要", { who: "leader" });
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"withdrawn",
		);
	});
});

// The screener's reason travels with what it routes, one fact in one place
// (`Escalation.screener.reason`): to the leader in its screening message,
// to the master on the escalation, never written again on the release.
describe("the screener's reason, with every routed escalation", () => {
	const screened = async (reply: string) => {
		const run = world({ screener: () => Promise.resolve(reply) });
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "本番の移行を実行してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await nextMoment();
		}
		return { run, id: one.id };
	};

	it("to the master: kept on the screener's verdict alone, the release naming whose it was", async () => {
		const { run, id } = await screened(
			"master\n本番への作用で取り消せない\n要約:\n本番の移行を実行してよいか",
		);
		const wire = boardEscalations(run.service.board.wire()).find(
			(one) => one.id === id,
		);
		expect(wire?.screener).toMatchObject({
			verdict: "master",
			reason: "本番への作用で取り消せない",
		});
		const released = run.service.escalations.byId(id);
		expect(released?.screening?.released?.by).toBe("screener");
		expect(released?.screening?.released?.reason).not.toContain(
			"本番への作用で取り消せない",
		);
		expect(
			run.logs.some(
				(line) =>
					line.includes(`[screener] !${String(id)}`) &&
					line.includes("本番への作用で取り消せない"),
			),
		).toBe(true);
	});

	it("sent back by the screener: withdrawn, its raiser told by DevHub what is missing and how to raise it again", async () => {
		const { run, id } = await screened(
			"return\n実行結果がない\n要約:\n本番の移行を実行してよいか",
		);
		expect(escalationState(run.service.escalations.byId(id)!)).toBe(
			"withdrawn",
		);
		expect(run.service.escalations.byId(id)?.withdrawn?.note).toContain(
			"スクリーナーが差し戻し: 実行結果がない",
		);
		run.later(61_000);
		await nextMoment();
		const told = run.to
			.filter((sent) => sent.agent === WORKER)
			.map((sent) => sent.text)
			.join("\n");
		expect(told).toContain("システム: ");
		expect(told).toContain("実行結果がない");
		// The reason is answered: the words as they were, or new ones.
		expect(told).toContain("escalation new で新しいエスカレーションとして");
		expect(told).toContain(`escalation reraise ${String(id)} --reply`);
		expect(told).toContain(`--returned ${String(id)} --reply`);
	});

	it("sent back, answered and raised again as it was: the screener reads its reason and the reply, not the earlier escalation, and may take it back", async () => {
		const asked: string[] = [];
		const replies = [
			"return\n自分で決められる\n要約:\n移行",
			"master\n確認する決まりがある\n要約:\n移行",
		];
		const run = world({
			screener: (prompt) => {
				asked.push(prompt);
				return Promise.resolve(replies[asked.length - 1]);
			},
		});
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "本番の移行",
			markdown: BODY,
			agentId: WORKER,
		});
		run.service.observe();
		await nextMoment();
		expect(asked).toHaveLength(1);
		run.status(WORKER, "idle");
		const again = run.service.escalations.reraiseEscalation(
			one.id,
			WORKER,
			"必ず確認する決まりです",
		);
		for (let pass = 0; pass < 3; pass += 1) {
			run.later(1_000);
			await nextMoment();
		}
		expect(asked).toHaveLength(2);
		expect(asked[1]).toContain("- スクリーナー: 自分で決められる");
		expect(asked[1]).toContain("- メンバー: 必ず確認する決まりです");
		expect(asked[1]).not.toContain(`!${String(one.id)}`);
		expect(run.service.escalations.byId(again.id)?.screener).toMatchObject({
			verdict: "master",
		});
		expect(escalationState(run.service.escalations.byId(again.id)!)).toBe(
			"open",
		);
	});

	it("to the master with a pre-check's suspicion: released all the same — the suspicion went to the screener in its question, which decided", async () => {
		const asked: string[] = [];
		const run = world({
			screener: (prompt) => {
				asked.push(prompt);
				return Promise.resolve(
					"master\n本番への作用で取り消せない\n要約:\nPR のマージ",
				);
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "PR 123 をマージしてよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await nextMoment();
		}
		expect(asked[0]).toContain(
			"事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。\n- 題に「PR 123」と番号があります",
		);
		const released = run.service.escalations.byId(one.id);
		expect(released?.screening?.released?.by).toBe("screener");
		expect(escalationState(released!)).toBe("open");
	});

	it("told which Issue and pull requests its task has, the screener and the leader's turn alike, so none that does not exist is asked for", async () => {
		const asked: string[] = [];
		const run = world({
			screener: (prompt) => {
				asked.push(prompt);
				return Promise.resolve(
					"leader\n取り消せる\n要約:\nIssue を起票してよいか",
				);
			},
		});
		const task = run.service.tasks.newTask({ title: "検索が遅い" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			title: "検索が遅い件の Issue を起票してよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await nextMoment();
		}
		const facts = cardFactsLine(task.id, { issue: undefined, pulls: [] });
		expect(asked[0]).toContain(facts);
		expect(asked[0]).not.toContain("事前確認で以下の点");
		expect(run.sent.some((text) => text.includes(facts))).toBe(true);
	});

	it("to the leader: its reason in the screening turn's message, so the leader knows why it was handed this", async () => {
		const { run, id } = await screened(
			"leader\n実装の選び方でリーダーが決められる\n要約:\n本番の移行の実装の選び方",
		);
		expect(
			run.sent.some(
				(text) =>
					text.includes(`!${String(id)}`) &&
					text.includes(
						"スクリーナー: リーダーへ: 実装の選び方でリーダーが決められる",
					),
			),
		).toBe(true);
	});
});
