import { declaredOf } from "./orchestratorWorld.testKit.js";
import type { EscalationNumber } from "../../model/orchestrationNumbers.js";
import {
	storedEscalation,
	storedFile,
	storedTask,
} from "../../model/tasksStorage/stored.testKit.js";
import { idsIn } from "./taskStore.testKit.js";
import { requestId } from "../../model/conversation.js";
import { taskSubject } from "../../model/subject.js";
import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { aQuestion, aQuestionAsk } from "../../model/conversation.testKit.js";
import {
	anAgentId,
	anEscalationNumber,
	aTaskNumber,
} from "../../model/ids.testKit.js";
import type { EscalationId } from "../../model/ids.js";
import { NoRouterSession } from "./forks.js";
import { charterFor } from "./orchestratorCharter.js";
import { describe, expect, it } from "vitest";
import type { QuestionAsk } from "../../model/conversationReadings.js";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";
import type { MemberResume } from "./memberWords.js";
import {
	escalationState,
	LISTED_WITHOUT_NARROWING,
} from "../../model/escalations.js";
import {
	observeAll,
	followed,
	ORCH,
	WORKER,
	OTHER,
	answerDeliveries,
	world,
	REC,
	BODY,
	REVIEW_BODY,
	taskWithMember,
	aRaise,
	toldTo,
	agentIn,
	aMemberRaise,
	closeIn,
	stateOf,
	observeWorker,
	aTurnOf,
	aWorldAgent,
} from "./orchestratorWorld.testKit.js";
import { taskWireOf } from "./boardWire.testKit.js";

/** A task of its own, with WORKER on it. */
const raiseOn = (run: ReturnType<typeof world>, title: string) => {
	const task = taskWithMember(run, { title });
	return run.service.escalations.raise(
		aRaise(task.id, { agentId: WORKER, title }),
	);
};

describe("the person's answer: straight to the agent, or to a handler", () => {
	it("a recommended yes goes to the leader too, never straight to the member", async () => {
		const run = world({ strictContact: true });
		const one = raiseOn(run, "移行");
		await run.service.answers.give(one.id, "はい");
		await nextMoment();
		expect(toldTo(run, WORKER)).toEqual([]);
		expect(run.of("person.answered")).toHaveLength(1);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toBeDefined();
		expect(stateOf(run, one)).toBe("answered");
		// Given to the leader: the field is cleared once its turn is over.
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
	});

	/** A member's own question on the board, and what became of the answer to it. */
	function memberAsks(
		screener?: (prompt: string) => Promise<string | undefined>,
	) {
		const run = world({
			strictContact: false,
			...(screener === undefined ? {} : { screener }),
		});
		const task = taskWithMember(run, { title: "調査" });
		const one = run.service.escalations.raise(
			aMemberRaise(task.id, {
				raisedBy: WORKER,
				title: "Issue にしますか",
				options: ["起票する", "しない"],
			}),
		);
		// Read by the screener: on the board.
		run.store.release(
			one.id,
			{ kind: "devhub" },
			"マスターのもの",
			run.clock.now(),
		);
		const toMember = () =>
			[
				...toldTo(run, WORKER).map((sent) => sent.text),
				...(run.store.task(task.id)?.instruction ?? []).map(
					(said) => said.text,
				),
			].join("\n");
		return { run, task, one, toMember };
	}

	it("one of the member's own choices alone goes to the member, and to no leader, with nothing asked", async () => {
		const asked: string[] = [];
		const { run, task, one, toMember } = memberAsks((prompt) => {
			asked.push(prompt);
			return Promise.resolve("leader");
		});
		await run.service.answers.give(one.id, "起票する", "起票する");
		await nextMoment();
		expect(asked.filter((one) => one.includes("マスターの答え ---"))).toEqual(
			[],
		);
		expect(run.of("person.answered")).toEqual([]);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		expect(run.service.escalations.byId(one.id)?.leaderCopy).toBeUndefined();
		expect(toMember()).toContain("への答え: 選択肢「起票する」");
	});

	it("its own choice goes to the member resumed since under another id, which the board names", async () => {
		const NEW = anAgentId("c0ffee00-0000-4000-8000-000000000000");
		const { run, task, one } = memberAsks();
		run.agents.push(aWorldAgent(NEW, { name: "resumed" }));
		run.service.tasks.succeedTaskAgent(task.id, WORKER, NEW);
		run.agents.splice(
			run.agents.findIndex(({ id }) => id === WORKER),
			1,
		);
		expect(taskWireOf(run, task.id).escalations[0]?.agentId).toBe(NEW);
		await run.service.answers.give(one.id, "起票する", "起票する");
		await nextMoment();
		expect(run.of("person.answered")).toEqual([]);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it("words to a member's question are sifted: the member's alone go to it, and to no leader", async () => {
		const { run, task, one, toMember } = memberAsks(() =>
			Promise.resolve("member"),
		);
		const given = run.service.answers.give(one.id, "それでいいよ", "起票する");
		// Owed from the moment it is given: a restart sifts it again.
		expect(run.store.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalationId: one.id, sifting: true },
		]);
		await given;
		await nextMoment();
		expect(run.of("person.answered")).toEqual([]);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		expect(toMember()).toContain(
			"への答え: 選択肢「起票する」 補足「それでいいよ」",
		);
	});

	it("words sifted for the member go to it though it was resumed under another id meanwhile", async () => {
		const NEW = anAgentId("c0ffee00-0000-4000-8000-000000000000");
		let read: (reply: string) => void = () => undefined;
		const { run, task, one } = memberAsks(
			() =>
				new Promise((resolve) => {
					read = resolve;
				}),
		);
		await run.service.answers.give(one.id, "それでいいよ", "起票する");
		await nextMoment();
		run.agents.push(aWorldAgent(NEW, { name: "resumed" }));
		run.service.tasks.succeedTaskAgent(task.id, WORKER, NEW);
		run.agents.splice(
			run.agents.findIndex(({ id }) => id === WORKER),
			1,
		);
		read("member");
		await nextMoment();
		expect(run.of("person.answered")).toEqual([]);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it.each([
		["it objects or teaches", () => Promise.resolve("leader")],
		["the reply names nobody", () => Promise.resolve("さあ")],
		["there is no profile", undefined],
		["the step fails", () => Promise.reject(new Error("down"))],
	] as const)("a leader reads the words where %s", async (_why, screener) => {
		const { run, one, toMember } = memberAsks(screener);
		await run.service.answers.give(one.id, "別のリポジトリに");
		await nextMoment();
		await nextMoment();
		expect(run.of("person.answered")).toHaveLength(1);
		expect(toMember()).not.toContain("別のリポジトリに");
	});

	it("a worded answer goes to the handler with the other open escalations, all of them without quick_text", async () => {
		const run = world({ strictContact: false });
		const one = raiseOn(run, "移行");
		await nextMoment();
		const task2 = run.service.tasks.newTask({ title: "別件" });
		const other = run.service.escalations.raise(
			aRaise(task2.id, { title: "別件の確認" }),
		);
		await nextMoment();
		await run.service.answers.give(one.id, "月曜にして");
		await nextMoment();
		expect(toldTo(run, WORKER)).toEqual([]);
		const answer = run.sent.find((text) => text.startsWith("!1 "))!;
		expect(answer).toContain(
			`関係しそうな開いているエスカレーション: !${String(other.number)}「別件の確認」 (%${String(task2.number)})`,
		);
		// Said by the charter (6), not restated here.
		expect(answer).not.toContain("その答えで決まるもの");
		expect(charterFor("fork", "devhub")).toContain(
			"その答えで決まるものも片付ける",
		);
	});

	/** `count` other questions open beside !1, and a `quick_text` pick in hand. */
	const many = (count: number, forks?: Parameters<typeof world>[0]) => {
		const asked: EscalationNumber[][] = [];
		let pick: (ids: readonly EscalationId[] | undefined) => void = () =>
			undefined;
		const run = world({
			...forks,
			purposes: { quick_text: ["quick"] },
			related: (_answer, candidates) => {
				asked.push(candidates.map((one) => one.number));
				return new Promise((resolve) => {
					pick = resolve;
				});
			},
		});
		raiseOn(run, "移行");
		for (let at = 0; at < count; at++) {
			const task = run.service.tasks.newTask({ title: `別件${String(at)}` });
			run.service.escalations.raise(
				aRaise(task.id, { title: `別件${String(at)}の確認` }),
			);
		}
		return {
			run,
			asked,
			pick: async (ids: readonly EscalationId[] | undefined) => {
				pick(ids);
				await nextMoment();
			},
		};
	};
	const followUps = (run: ReturnType<typeof world>) =>
		run.sent.filter((text) => text.startsWith("!1 への回答の続き"));

	it("few others are listed with the answer, and no model is asked", async () => {
		const { run, asked } = many(LISTED_WITHOUT_NARROWING);
		await nextMoment();
		await run.service.answers.give(
			idsIn(run.store).escalation(1),
			"月曜にして",
		);
		await nextMoment();
		expect(asked).toEqual([]);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toContain(
			"別件4の確認",
		);
	});

	it("many others: the answer goes without waiting, and the related ones follow", async () => {
		const { run, asked, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await nextMoment();
		await run.service.answers.give(
			idsIn(run.store).escalation(1),
			"月曜にして",
		);
		await nextMoment();
		// The pick has not answered: the answer is gone all the same.
		const answer = run.sent.find((text) => text.startsWith("!1 「"))!;
		expect(answer).toContain("このあと届く");
		expect(answer).not.toContain("別件");
		expect(asked).toEqual([[2, 3, 4, 5, 6, 7]]);
		expect(followUps(run)).toEqual([]);
		await pick([idsIn(run.store).escalation(3)]);
		expect(followUps(run)).toEqual([
			expect.stringContaining("!3「別件1の確認」 (%3)"),
		]);
		expect(followUps(run)[0]).not.toContain("別件0");
	});

	it("writes the person's answer to the main leader as their words and the follow-up as DevHub's", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answers.give(
			idsIn(run.store).escalation(1),
			"月曜にして",
		);
		await pick([idsIn(run.store).escalation(3)]);
		const to = (start: string) =>
			run.to.filter((one) => one.agent === ORCH && one.text.startsWith(start));
		const [answer] = to("!1 「");
		const [followUp] = to("!1 への回答の続き");
		expect(answer?.origin).toBe("person-words");
		expect(followUp?.origin ?? "event").toBe("event");
	});

	it("many others, none related: nothing more is sent", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answers.give(
			idsIn(run.store).escalation(1),
			"月曜にして",
		);
		await pick([]);
		expect(followUps(run)).toEqual([]);
	});

	it("many others, the pick failing: all of them follow", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await nextMoment();
		await run.service.answers.give(
			idsIn(run.store).escalation(1),
			"月曜にして",
		);
		await nextMoment();
		await pick(undefined);
		expect(followUps(run)[0]).toContain("別件5の確認");
	});

	it("has the answer recorded and kept for the leader the first time anything sees the question closed, even on disk", async () => {
		const dir = makeTempDir("answer-");
		const store = TaskStore.load(dir).store;
		let sent: readonly string[] = [];
		// What a restart at each write would find, and what had gone by then.
		// Registered before the service's own listeners: it looks first.
		const seen: { told: boolean }[] = [];
		let watching = false;
		store.onChange(() => {
			if (!watching) return;
			// As DevHub quitting here would leave it.
			store.flush();
			const loaded = TaskStore.load(dir).store;
			if (loaded.escalations()[0]?.answer === undefined) return;
			seen.push({
				// On disk with the close: the answer for the leader, or given.
				told:
					loaded.tasks()[0]?.escalationAnswers !== undefined ||
					sent.some((text) => text.startsWith("!1 ")),
			});
		});
		// A `quick_text` that never answers: nothing may wait for it.
		const run = world({
			store,
			purposes: { quick_text: ["quick"] },
			summarize: () => new Promise<string>(() => undefined),
		});
		sent = run.sent;
		raiseOn(run, "移行");
		const other = run.service.tasks.newTask({ title: "別件" });
		run.service.escalations.raise(aRaise(other.id, { title: "別件の確認" }));
		watching = true;
		await run.service.answers.give(
			idsIn(run.store).escalation(1),
			"月曜にして",
		);
		expect(seen[0]).toEqual({ told: true });
		// Restarted: closed, and the answer still there.
		store.flush();
		expect(escalationState(TaskStore.load(dir).store.escalations()[0]!)).toBe(
			"answered",
		);
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	it("gives the person's answer to a leader turn, not the member, even once the member works; one withdrawn meanwhile refuses the answer, saying so", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "移行" });
		run.status(WORKER, "idle");
		const one = await run.raiseShown(
			aRaise(task.id, { title: "いつ出すか", agentId: WORKER }),
		);
		await run.service.answers.give(one.id, "別のプロファイルでやり直して");
		run.status(WORKER, "working");
		expect(
			run.to
				.filter((one) => one.text.includes("別のプロファイルでやり直して"))
				.map((one) => one.agent),
		).toContain(ORCH);
		expect(toldTo(run, WORKER, "別のプロファイルでやり直して")).toEqual([]);
		// Kept while the leader's turn carries it (not due: never sent
		// twice), consumed when that turn is over.
		expect(run.store.task(task.id)?.escalationAnswers).toHaveLength(1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		// The next one, withdrawn as the member ran: the answer is refused.
		run.status(WORKER, "idle");
		const two = await run.raiseShown(
			aRaise(task.id, { title: "次はいつ", agentId: WORKER }),
		);
		run.status(WORKER, "working");
		await expect(run.service.answers.give(two.id, "あとで")).rejects.toThrow(
			/取り下げられた .*答えは送っていない/u,
		);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it("gives answers in a row to the leader every one, in order: a later one never takes an earlier one's place", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "移行" });
		run.status(WORKER, "idle");
		await nextMoment();
		// The first, the leader's; the next two, DevHub's failures (shown at
		// once: a leader's draft waits while an answer is on its way).
		const ask = async (title: string) =>
			title === "いつ出すか"
				? await run.raiseShown(aRaise(task.id, { title, agentId: WORKER }))
				: run.store.raiseByDevhub(
						{
							taskId: task.id,
							condition: {
								subject: taskSubject(task.id),
								kind: "permission",
								marks: { agentId: WORKER, request: requestId(title) },
							},
							title,
							markdown: BODY,
						},
						run.clock.now(),
					).escalation;
		const words = ["月曜に出して", "staging に出して", "告知もして"];
		// The deliveries the leader acts on (it carries them: no copy besides).
		const given = () =>
			run.to
				.filter((one) => one.agent === ORCH && one.origin === "person-words")
				.flatMap((one) => words.filter((each) => one.text.includes(each)));
		// The first goes at once, to a leader turn about the task; while it
		// runs, the next two wait, both.
		const first = await ask("いつ出すか");
		await nextMoment();
		await run.service.answers.give(first.id, words[0]!);
		await nextMoment();
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "working");
		await nextMoment();
		const second = await ask("どこに出すか");
		await nextMoment();
		await run.service.answers.give(second.id, words[1]!);
		await nextMoment();
		const third = await ask("告知は");
		await nextMoment();
		await run.service.answers.give(third.id, words[2]!);
		await nextMoment();
		// The first stays until its turn is over: carried, not due.
		expect(
			run.store
				.task(task.id)
				?.escalationAnswers?.map((one) => one.escalationId),
		).toEqual([first.id, second.id, third.id]);
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "idle");
		await nextMoment();
		expect(given()).toEqual(words.slice(0, 2));
		expect(
			run.store
				.task(task.id)
				?.escalationAnswers?.map((one) => one.escalationId),
		).toEqual([second.id, third.id]);
		await aTurnOf(run, ORCH);
		expect(given()).toEqual(words);
		await aTurnOf(run, ORCH);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	/** A leader's proceed on a new task worked by WORKER, for an answer. */
	it("keeps the person's answer queued for a leader turn across a restart of DevHub, and tells it once (consumed only when its turn is over)", async () => {
		const dir = makeTempDir("answer-queued-");
		const first = world({
			store: TaskStore.load(dir).store,
			// The main leader has no session to fork yet: the answer's
			// turn waits in the queue for its init.
			forks: {
				problem: () => undefined,
				start: () =>
					Promise.reject(new NoRouterSession("no session to fork yet")),
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = raiseOn(first, "移行");
		await first.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		first.service.observe();
		await nextMoment();
		expect(
			first.service.leaderTurns
				.forkList()
				.filter((each) => each.person === true),
		).toEqual([expect.objectContaining({ kind: "queued" })]);
		expect(answerDeliveries(first, one.number)).toEqual([]);
		// Carried: kept, and not due (never handed over twice).
		expect(first.store.task(one.taskId!)?.escalationAnswers).toHaveLength(1);
		expect(first.of("person.answered")).toHaveLength(1);
		first.store.flush();
		// DevHub restarts: the queue was memory, the answer is in the file.
		const second = world({ store: TaskStore.load(dir).store });
		await nextMoment();
		expect(answerDeliveries(second, one.number)).toHaveLength(1);
		second.routerDone();
		expect(second.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		second.later(60_000);
		expect(answerDeliveries(second, one.number)).toHaveLength(1);
	});

	it("gives the leader an answer an older DevHub kept as a `human.answered` event, with the person's words: converted once (version 5 to 7), never an empty line", async () => {
		const dir = makeTempDir("answer-v5-");
		// The file as version 5 kept it, before the person's types were
		// `person.*`: the event made at the answer.
		writeFileSync(
			join(dir, TASKS_FILE),
			JSON.stringify(
				storedFile(5, {
					nextEscalation: 2,
					tasks: [
						storedTask(1, {
							title: "移行",
							agents: [
								{ agentId: WORKER, name: "worker", sessions: [], boundAt: 1 },
							],
							escalationAnswers: [
								{
									escalation: 1,
									at: 1,
									event: {
										type: "human.answered",
										task: { id: 1 },
										escalationId: 1,
										title: "移行",
										agents: [],
										answers: [{ text: "月曜に出して" }],
									},
								},
							],
						}),
					],
					escalations: [
						storedEscalation(1, 1, {
							title: "移行",
							agentId: WORKER,
							answer: { markdown: "月曜に出して", at: 3 },
						}),
					],
				}),
			),
		);
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toContain("converted to version 13");
		expect(readdirSync(dir)).toContain(`${TASKS_FILE}.v5.migrated`);
		const second = world({ store: loaded.store });
		await nextMoment();
		const told = answerDeliveries(second, anEscalationNumber(1));
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain("月曜に出して");
		expect(told[0]!.text).not.toContain("human.answered");
		second.routerDone();
		expect(
			second.store.taskCalled(aTaskNumber(1)).escalationAnswers,
		).toBeUndefined();
	});

	it("keeps the person's answer a leader turn carries when its orchestrator stops before taking the words, and tells the next one", async () => {
		const hold = { on: false };
		const run = world({
			// The main leader's CLI never takes the words while `hold` is on.
			taken: (agent) =>
				agent === ORCH && hold.on ? new Promise(() => undefined) : undefined,
		});
		const one = raiseOn(run, "移行");
		hold.on = true;
		await run.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		expect(answerDeliveries(run, one.number)).toHaveLength(1);
		expect(
			run.service.leaderTurns.forkList().filter((each) => each.person === true),
		).toEqual([expect.objectContaining({ kind: "working" })]);
		// The orchestrator stops: its turn closes with its words untaken —
		// nothing consumed, the answer due again.
		run.service.leaderTurns.release();
		run.later(1_000);
		expect(
			run.service.leaderTurns.forkList().filter((each) => each.person === true),
		).toEqual([]);
		expect(run.store.task(one.taskId!)?.escalationAnswers).toHaveLength(1);
		expect(
			run.logs.some((line) =>
				line.includes("with words not taken: not counted, said again"),
			),
		).toBe(true);
		// The next orchestrator is told it, and its turn over consumes it.
		hold.on = false;
		run.service.leaderTurns.assign(ORCH);
		run.later(1_000);
		expect(answerDeliveries(run, one.number)).toHaveLength(2);
		run.routerDone();
		expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		run.later(60_000);
		expect(answerDeliveries(run, one.number)).toHaveLength(2);
	});

	it("consumes the person's answer a running leader turn carries when that turn is over, even after its orchestrator stopped", async () => {
		const run = world();
		const one = raiseOn(run, "移行");
		await run.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		expect(answerDeliveries(run, one.number)).toHaveLength(1);
		// The words taken, the turn ran: the router going ends it, counted.
		run.service.leaderTurns.release();
		run.later(1_000);
		expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		run.service.leaderTurns.assign(ORCH);
		run.later(1_000);
		expect(answerDeliveries(run, one.number)).toHaveLength(1);
	});
});

describe("the person's pictures with their words (docs/orchestrator.md, 「Pictures with the person's words」)", () => {
	const PNG = new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7,
	]);
	const SVG = new TextEncoder().encode("<svg></svg>");
	const shot = { name: "shot.png", bytes: PNG };
	const kept = (run: ReturnType<typeof world>, kind: string, id: number) => {
		const folder = join(run.devhubRoot, kind, String(id));
		return readdirSync(folder).map((name) => join(folder, name));
	};

	it("an instruction's are kept once in the task's folder and go to the member as the message's pictures", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "画面" });
		run.status(WORKER, "working");
		await nextMoment();
		run.service.memberWords.instruct(
			task.id,
			"この崩れを直して\n\n![崩れ](shot.png)",
			[shot],
		);
		await nextMoment();
		const paths = kept(run, "tasks", task.number);
		expect(paths).toHaveLength(1);
		const told = toldTo(run, WORKER, "この崩れを直して");
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		expect(told[0]!.text).toContain("マスターの添付画像 1 枚");
		await loopTurn();
		expect(run.store.task(task.id)?.instruction).toBeUndefined();
		// A picture alone, placed by its name, is an instruction; nothing at all is not.
		run.service.memberWords.instruct(task.id, "![崩れ](shot.png)", [shot]);
		await nextMoment();
		expect(run.to.at(-1)?.pictures).toHaveLength(1);
		expect(() => run.service.memberWords.instruct(task.id, "  ")).toThrow(
			/指示には言葉か画像を付けてください/u,
		);
	});

	it("refuses a picture a model cannot read, keeping nothing and sending nothing", () => {
		const run = world();
		const task = taskWithMember(run, { title: "画面" });
		expect(() =>
			run.service.memberWords.instruct(task.id, "見て ![](logo.svg)", [
				{ name: "logo.svg", bytes: SVG },
			]),
		).toThrow(/logo\.svg は PNG、JPEG、GIF、WebP の画像ではありません/u);
		expect(run.store.task(task.id)?.instruction).toBeUndefined();
		expect(() => kept(run, "tasks", task.number)).toThrow();
		expect(toldTo(run, WORKER)).toEqual([]);
	});

	it("an instruction's wait with it across a restart, and go when it goes", () => {
		const dir = makeTempDir("pictures-held-");
		const first = world({ store: TaskStore.load(dir).store });
		const task = taskWithMember(first, { title: "画面" });
		first.status(WORKER, "working");
		// The person talks with the member: DevHub's words wait.
		first.service.directTalk.setDirectTalk(WORKER, true);
		first.service.memberWords.instruct(task.id, "これを見て ![](shot.png)", [
			shot,
		]);
		const paths = kept(first, "tasks", task.number);
		first.store.flush();
		const loaded = TaskStore.load(dir).store;
		expect(loaded.task(task.id)?.instruction).toEqual([
			expect.objectContaining({ from: "person", pictures: paths }),
		]);
		const second = world({ store: loaded });
		// The first save after the restart observes the member.
		observeAll(second, [followed(WORKER)]);
		second.status(WORKER, "working");
		second.service.directTalk.setDirectTalk(WORKER, false);
		second.service.observe();
		const told = toldTo(second, WORKER, "これを見て");
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		// Its save written now, not into the folder once it is removed.
		second.store.flush();
	});

	it("an instruction's go with the resume of a stopped member waiting behind max_running", async () => {
		const starts: MemberResume[] = [];
		const run = world({
			maxRunning: 1,
			resumeMember: (start) => {
				starts.push(start);
				return Promise.resolve(anAgentId("resumed"));
			},
		});
		const busy = taskWithMember(run, { title: "動いている" }, OTHER);
		run.status(OTHER, "working");
		const task = taskWithMember(run, { title: "再開" });
		observeWorker(run);
		closeIn(run, WORKER);
		observeAll(run, []);
		run.service.memberWords.instruct(
			task.id,
			"続きをこの画面から ![](shot.png)",
			[shot],
		);
		await loopTurn();
		expect(starts).toEqual([]);
		const paths = kept(run, "tasks", task.number);
		expect(run.store.task(task.id)?.instruction?.[0]?.pictures).toEqual(paths);
		// Where they are kept is main's: no page and no command is told.
		expect(taskWireOf(run, task.id).instruction?.[0]).not.toHaveProperty(
			"pictures",
		);
		// The slot frees: the busy task's member leaves it.
		run.store.unbind(busy.id, OTHER, run.clock.now());
		run.later(1_000);
		await loopTurn();
		expect(starts).toHaveLength(1);
		expect(starts[0]).toEqual({
			agentId: WORKER,
			text: expect.stringContaining("続きをこの画面から"),
			pictures: paths,
		});
	});

	it("an answer's are kept in the escalation's folder and go to the leader, never the member", async () => {
		const run = world({ strictContact: true });
		const one = raiseOn(run, "移行");
		await run.service.answers.give(
			one.id,
			"この画面のとおりに ![](shot.png)",
			undefined,
			[shot],
		);
		await nextMoment();
		const paths = kept(run, "escalations", one.number);
		expect(paths).toEqual([expect.stringMatching(/answer-\d+-1\.png$/u)]);
		expect(toldTo(run, WORKER)).toEqual([]);
		const told = answerDeliveries(run, one.number);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		expect(told[0]!.text).toContain("マスターの添付画像 1 枚");
	});

	it("an option pressed with pictures sends both: the option, and the pictures as its supplement", async () => {
		const run = world({ strictContact: true });
		const task = taskWithMember(run, { title: "移行" });
		const one = run.service.escalations.raise(
			aRaise(task.id, {
				recommendation: { ...REC, option: "A 案" },
				agentId: WORKER,
				title: "どちら",
				options: ["A 案", "B 案"],
			}),
		);
		await nextMoment();
		await run.service.answers.give(one.id, "![](shot.png)", "B 案", [shot]);
		await nextMoment();
		const told = run.to.filter((each) => each.agent === ORCH && each.pictures);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(kept(run, "escalations", one.number));
	});

	it("an answer's wait for the leader across a restart, kept in the file by their paths", async () => {
		const dir = makeTempDir("pictures-answer-");
		const first = world({
			store: TaskStore.load(dir).store,
			strictContact: true,
		});
		const one = raiseOn(first, "移行");
		// No orchestrator runs: the answer waits for one.
		first.service.leaderTurns.release();
		await first.service.answers.give(
			one.id,
			"この画面のとおりに ![](shot.png)",
			undefined,
			[shot],
		);
		const paths = kept(first, "escalations", one.number);
		first.store.flush();
		const raw = readFileSync(join(dir, TASKS_FILE), "utf8");
		expect(raw).toContain(paths[0]!);
		// The bytes are kept once, in the folder: never in the file.
		expect(raw).not.toContain(Buffer.from(PNG).toString("base64"));
		const second = world({ store: TaskStore.load(dir).store });
		await nextMoment();
		const told = answerDeliveries(second, one.number);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		second.store.flush();
	});

	it("refuses pictures where no model reads them: 「完了」 on a done closes by rule", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "移行" });
		const done = await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const one = declaredOf(done);
		await expect(
			run.service.answers.give(one.id, "完了 ![](shot.png)", "完了", [shot]),
		).rejects.toThrow(
			/「完了」は DevHub が決まったとおりに済ませるので、画像はだれにも読まれません/u,
		);
		// Put back as it was: still open, the task not closed, nothing kept.
		expect(run.service.escalations.byId(one.id)?.answer).toBeUndefined();
		expect(run.store.task(task.id)).toBeDefined();
		expect(() => kept(run, "escalations", one.number)).toThrow();
		// 直してほしい goes to the leader: pictures go with it.
		await run.service.answers.give(
			one.id,
			"ここが違う ![](shot.png)",
			"直してほしい",
			[shot],
		);
		expect(kept(run, "escalations", one.number)).toHaveLength(1);
	});

	it("keeps pictures on an answer to a CLI's question for the leader, like every answer's (none goes straight to the CLI)", async () => {
		const run = world();
		taskWithMember(run, { title: "移行" });
		run.status(WORKER, "working");
		const agent = agentIn(run, WORKER);
		agent.question = aQuestionAsk({
			questions: [
				aQuestion({
					id: "方式",
					header: "方式",
					text: "どちら?",
					options: [{ label: "一括", description: "", preview: undefined }],
					allowsOther: true,
				}),
			],
		}) satisfies QuestionAsk;
		run.status(WORKER, "waiting");
		const asked = run.service.cliAsks.forwardQuestion(WORKER, "q1", undefined);
		await run.service.answers.give(asked.id, "一括 ![](shot.png)", "一括", [
			shot,
		]);
		expect(kept(run, "escalations", asked.number)).toHaveLength(1);
		expect(run.service.escalations.byId(asked.id)?.answer?.option).toBe("一括");
	});

	it("refuses pictures their words do not place, or two of one name, keeping and sending nothing", async () => {
		const run = world({ strictContact: true });
		const task = taskWithMember(run, { title: "画面" });
		expect(() =>
			run.service.memberWords.instruct(task.id, "この崩れを直して", [shot]),
		).toThrow(/shot\.png/u);
		expect(() =>
			run.service.memberWords.instruct(task.id, "![](shot.png)", [shot, shot]),
		).toThrow(/shot\.png/u);
		expect(() => kept(run, "tasks", task.number)).toThrow();
		expect(toldTo(run, WORKER)).toEqual([]);
		const one = raiseOn(run, "移行");
		await expect(
			run.service.answers.give(one.id, "この画面のとおりに", undefined, [shot]),
		).rejects.toThrow(/shot\.png/u);
		expect(run.service.escalations.byId(one.id)?.answer).toBeUndefined();
	});

	it("points each placed picture at its kept copy in the words that go", async () => {
		const run = world();
		const task = taskWithMember(run, { title: "画面" });
		run.status(WORKER, "working");
		await nextMoment();
		run.service.memberWords.instruct(
			task.id,
			"ここ ![崩れ](shot.png) を直して",
			[shot],
		);
		await nextMoment();
		const [path] = kept(run, "tasks", task.number);
		const told = toldTo(run, WORKER, "を直して");
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(`![崩れ](<${path!}>)`);
		expect(told[0]!.text).not.toContain("](shot.png)");
	});
});

describe("an instruction beside an open question (docs/orchestrator.md, 「The task popover's composer」)", () => {
	const raise = (run: ReturnType<typeof world>) => {
		const task = taskWithMember(run, { title: "移行" });
		const one = run.service.escalations.raise(
			aRaise(task.id, { agentId: WORKER, title: "進めてよいか" }),
		);
		return { task, one };
	};

	it("moves the task and withdraws the question, as any instruction does", () => {
		const run = world({ strictContact: true });
		const { task, one } = raise(run);
		run.status(WORKER, "working");
		run.service.memberWords.instruct(task.id, "その前にテストを足して");
		expect(run.service.escalations.byId(one.id)?.withdrawn).toBeDefined();
	});

	it("withdraws a question the person is typing an answer to all the same (no escalation shown while the member runs): their answer, sent, is refused saying so", async () => {
		const run = world({ strictContact: true });
		const { task, one } = raise(run);
		await nextMoment();
		run.status(WORKER, "working");
		await nextMoment();
		run.answering.add(one.id);
		run.service.memberWords.instruct(task.id, "その前にテストを足して");
		await nextMoment();
		const told = toldTo(run, WORKER, "その前にテストを足して");
		expect(told).toHaveLength(1);
		expect(run.service.escalations.byId(one.id)?.withdrawn).toBeDefined();
		await expect(run.service.answers.give(one.id, "よい")).rejects.toThrow(
			/取り下げられた/u,
		);
		await nextMoment();
	});
});
