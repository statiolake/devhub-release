import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { requestId } from "../../model/conversation.js";
import { aQuestion } from "../../model/conversation.testKit.js";
import { sessionId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import {
	escalationId,
	type EscalationId,
	taskId,
} from "../../model/orchestrationIds.js";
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
} from "./orchestratorWorld.testKit.js";

describe("the person's answer: straight to the agent, or to a handler", () => {
	const raiseOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.tasks.newTask({ title });
		run.service.tasks.bindTask(task.id, WORKER);
		return run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title,
			markdown: BODY,
		});
	};

	it("a recommended yes goes to the leader too, never straight to the member", async () => {
		const run = world({ strictContact: true });
		const one = raiseOn(run, "移行");
		await run.service.answers.give(one.id, "はい");
		await nextMoment();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		expect(run.of("person.answered")).toHaveLength(1);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toBeDefined();
		expect(escalationState(run.service.escalations.byId(one.id)!)).toBe(
			"answered",
		);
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
		const task = run.service.tasks.newTask({ title: "調査" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			taskId: task.id,
			agentId: WORKER,
			raisedBy: WORKER,
			title: "Issue にしますか",
			markdown: BODY,
			options: ["起票する", "しない"],
		});
		// Read by the screener: on the board.
		run.store.release(one.id, "devhub", "マスターのもの", run.clock.now());
		const toMember = () =>
			[
				...run.to
					.filter((sent) => sent.agent === WORKER)
					.map((sent) => sent.text),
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

	it("words to a member's question are sifted: the member's alone go to it, and to no leader", async () => {
		const { run, task, one, toMember } = memberAsks(() =>
			Promise.resolve("member"),
		);
		const given = run.service.answers.give(one.id, "それでいいよ", "起票する");
		// Owed from the moment it is given: a restart sifts it again.
		expect(run.store.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: one.id, sifting: true },
		]);
		await given;
		await nextMoment();
		expect(run.of("person.answered")).toEqual([]);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		expect(toMember()).toContain(
			"への答え: 選択肢「起票する」 補足「それでいいよ」",
		);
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
		const other = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task2.id,
			title: "別件の確認",
			markdown: BODY,
		});
		await nextMoment();
		await run.service.answers.give(one.id, "月曜にして");
		await nextMoment();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		const answer = run.sent.find((text) => text.startsWith("!1 "))!;
		expect(answer).toContain(
			`関係しそうな開いているエスカレーション: !${String(other.id)} %${String(task2.id)}「別件の確認」`,
		);
		// What to do with them is the charter's (6), not restated here.
		expect(answer).not.toMatch(/同じ判断で片づくもの/u);
		expect(charterFor("fork", "devhub")).toContain(
			"同じ判断で片づくものは、代理判断待ちならその番で代理回答し",
		);
	});

	/** `count` other questions open beside !1, and a `quick_text` pick in hand. */
	const many = (count: number, forks?: Parameters<typeof world>[0]) => {
		const asked: number[][] = [];
		let pick: (ids: readonly EscalationId[] | undefined) => void = () =>
			undefined;
		const run = world({
			...forks,
			purposes: { quick_text: ["quick"] },
			related: (_answer, candidates) => {
				asked.push(candidates.map((one) => one.id));
				return new Promise((resolve) => {
					pick = resolve;
				});
			},
		});
		raiseOn(run, "移行");
		for (let at = 0; at < count; at++) {
			const task = run.service.tasks.newTask({ title: `別件${String(at)}` });
			run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				recommendation: REC,
				taskId: task.id,
				title: `別件${String(at)}の確認`,
				markdown: BODY,
			});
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
		await run.service.answers.give(escalationId(1), "月曜にして");
		await nextMoment();
		expect(asked).toEqual([]);
		expect(run.sent.find((text) => text.startsWith("!1 "))).toContain(
			"別件4の確認",
		);
	});

	it("many others: the answer goes without waiting, and the related ones follow", async () => {
		const { run, asked, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await nextMoment();
		await run.service.answers.give(escalationId(1), "月曜にして");
		await nextMoment();
		// The pick has not answered: the answer is gone all the same.
		const answer = run.sent.find((text) => text.startsWith("!1 「"))!;
		expect(answer).toContain("このあと届く");
		expect(answer).not.toContain("別件");
		expect(asked).toEqual([[2, 3, 4, 5, 6, 7]]);
		expect(followUps(run)).toEqual([]);
		await pick([escalationId(3)]);
		expect(followUps(run)).toEqual([
			expect.stringContaining("!3 %3「別件1の確認」"),
		]);
		expect(followUps(run)[0]).not.toContain("別件0");
	});

	it("writes the person's answer to the main leader as their words and the follow-up as DevHub's", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answers.give(escalationId(1), "月曜にして");
		await pick([escalationId(3)]);
		const to = (start: string) =>
			run.to.filter((one) => one.agent === ORCH && one.text.startsWith(start));
		const [answer] = to("!1 「");
		const [followUp] = to("!1 への回答の続き");
		expect(answer?.origin).toBe("person-words");
		expect(followUp?.origin ?? "event").toBe("event");
	});

	it("many others, none related: nothing more is sent", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await run.service.answers.give(escalationId(1), "月曜にして");
		await pick([]);
		expect(followUps(run)).toEqual([]);
	});

	it("many others, the pick failing: all of them follow", async () => {
		const { run, pick } = many(LISTED_WITHOUT_NARROWING + 1);
		await nextMoment();
		await run.service.answers.give(escalationId(1), "月曜にして");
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
			if (loaded.escalation(escalationId(1))?.answer === undefined) return;
			seen.push({
				// On disk with the close: the answer for the leader, or given.
				told:
					loaded.task(taskId(1))?.escalationAnswers !== undefined ||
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
		run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: other.id,
			title: "別件の確認",
			markdown: BODY,
		});
		watching = true;
		await run.service.answers.give(escalationId(1), "月曜にして");
		expect(seen[0]).toEqual({ told: true });
		// Restarted: closed, and the answer still there.
		store.flush();
		expect(
			escalationState(TaskStore.load(dir).store.escalation(escalationId(1))!),
		).toBe("answered");
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	it("gives the person's answer to a leader turn, not the member, even once the member works; one withdrawn meanwhile refuses the answer, saying so", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "idle");
		const one = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "いつ出すか",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answers.give(one.id, "別のプロファイルでやり直して");
		run.status(WORKER, "working");
		expect(
			run.to
				.filter((one) => one.text.includes("別のプロファイルでやり直して"))
				.map((one) => one.agent),
		).toContain(ORCH);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("別のプロファイルでやり直して"),
			),
		).toEqual([]);
		// Kept while the leader's turn carries it (not due: never sent
		// twice), consumed when that turn is over.
		expect(run.store.task(task.id)?.escalationAnswers).toHaveLength(1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		// The next one, withdrawn as the member ran: the answer is refused.
		run.status(WORKER, "idle");
		const two = await run.raiseShown({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "次はいつ",
			markdown: BODY,
			agentId: WORKER,
		});
		run.status(WORKER, "working");
		await expect(run.service.answers.give(two.id, "あとで")).rejects.toThrow(
			/取り下げられた .*答えは送っていない/u,
		);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	it("gives answers in a row to the leader every one, in order: a later one never takes an earlier one's place", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "idle");
		await nextMoment();
		// The first, the leader's; the next two, DevHub's failures (shown at
		// once: a leader's draft waits while an answer is on its way).
		const ask = async (title: string) =>
			title === "いつ出すか"
				? await run.raiseShown({
						origin: "leader",
						kind: "question",
						recommendation: REC,
						taskId: task.id,
						title,
						markdown: BODY,
						agentId: WORKER,
					})
				: run.store.raiseByDevhub(
						{
							taskId: task.id,
							condition: {
								subject: `task ${String(task.id)}`,
								kind: "unseen_words",
								marks: title,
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
			run.store.task(task.id)?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([first.id, second.id, third.id]);
		expect(given()).toEqual([words[0]]);
		run.status(ORCH, "idle");
		await nextMoment();
		expect(given()).toEqual(words.slice(0, 2));
		expect(
			run.store.task(task.id)?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([second.id, third.id]);
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		expect(given()).toEqual(words);
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
	});

	/** A leader's proceed on a new task worked by WORKER, for an answer. */
	const askOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.tasks.newTask({ title });
		run.service.tasks.bindTask(task.id, WORKER);
		return run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title,
			markdown: BODY,
			agentId: WORKER,
		});
	};

	const toldAnswer = (run: ReturnType<typeof world>, id: number) =>
		answerDeliveries(run, id);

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
		const one = askOn(first, "移行");
		await first.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		first.service.observe();
		await nextMoment();
		expect(
			first.service.leaderTurns
				.forkList()
				.filter((each) => each.person === true),
		).toEqual([expect.objectContaining({ state: "queued" })]);
		expect(toldAnswer(first, one.id)).toEqual([]);
		// Carried: kept, and not due (never handed over twice).
		expect(first.store.task(one.taskId!)?.escalationAnswers).toHaveLength(1);
		expect(first.of("person.answered")).toHaveLength(1);
		first.store.flush();
		// DevHub restarts: the queue was memory, the answer is in the file.
		const second = world({ store: TaskStore.load(dir).store });
		await nextMoment();
		expect(toldAnswer(second, one.id)).toHaveLength(1);
		second.routerDone();
		expect(second.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		second.later(60_000);
		expect(toldAnswer(second, one.id)).toHaveLength(1);
	});

	it("gives the leader an answer an older DevHub kept as a `human.answered` event, with the person's words: converted once (version 5 to 7), never an empty line", async () => {
		const dir = makeTempDir("answer-v5-");
		const first = world({
			store: TaskStore.load(dir).store,
			forks: {
				problem: () => undefined,
				start: () =>
					Promise.reject(new NoRouterSession("no session to fork yet")),
				finished: () => Promise.resolve({ over: false, text: undefined }),
				close: () => undefined,
			},
		});
		const one = askOn(first, "移行");
		await first.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		first.store.flush();
		// The file as version 5 kept it, before the person's types were
		// `person.*`: the event made at the answer.
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			version: number;
			tasks: Record<string, unknown>[];
		};
		raw.version = 5;
		raw.tasks = raw.tasks.map((task) =>
			task["id"] === one.taskId
				? {
						...task,
						escalationAnswers: [
							{
								escalation: one.id,
								at: 1,
								event: {
									type: "human.answered",
									task: { id: one.taskId },
									escalationId: one.id,
									title: one.title,
									agents: [],
									answers: [{ text: "月曜に出して" }],
								},
							},
						],
					}
				: task,
		);
		writeFileSync(path, JSON.stringify(raw));
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toContain("converted to version 11");
		expect(readdirSync(dir)).toContain(`${TASKS_FILE}.v5.migrated`);
		const second = world({ store: loaded.store });
		await nextMoment();
		const told = toldAnswer(second, one.id);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain("月曜に出して");
		expect(told[0]!.text).not.toContain("human.answered");
		second.routerDone();
		expect(second.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
	});

	it("keeps the person's answer a leader turn carries when its orchestrator stops before taking the words, and tells the next one", async () => {
		const hold = { on: false };
		const run = world({
			// The main leader's CLI never takes the words while `hold` is on.
			taken: (agent) =>
				agent === ORCH && hold.on ? new Promise(() => undefined) : undefined,
		});
		const one = askOn(run, "移行");
		hold.on = true;
		await run.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		expect(toldAnswer(run, one.id)).toHaveLength(1);
		expect(
			run.service.leaderTurns.forkList().filter((each) => each.person === true),
		).toEqual([expect.objectContaining({ state: "working" })]);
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
		expect(toldAnswer(run, one.id)).toHaveLength(2);
		run.routerDone();
		expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		run.later(60_000);
		expect(toldAnswer(run, one.id)).toHaveLength(2);
	});

	it("consumes the person's answer a running leader turn carries when that turn is over, even after its orchestrator stopped", async () => {
		const run = world();
		const one = askOn(run, "移行");
		await run.service.answers.give(one.id, "月曜に出して");
		await nextMoment();
		expect(toldAnswer(run, one.id)).toHaveLength(1);
		// The words taken, the turn ran: the router going ends it, counted.
		run.service.leaderTurns.release();
		run.later(1_000);
		expect(run.store.task(one.taskId!)?.escalationAnswers).toBeUndefined();
		run.service.leaderTurns.assign(ORCH);
		run.later(1_000);
		expect(toldAnswer(run, one.id)).toHaveLength(1);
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
		const task = run.service.tasks.newTask({ title: "画面" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.service.memberWords.instruct(
			task.id,
			"この崩れを直して\n\n![崩れ](shot.png)",
			[shot],
		);
		await nextMoment();
		const paths = kept(run, "tasks", task.id);
		expect(paths).toHaveLength(1);
		const told = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("この崩れを直して"),
		);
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
		const task = run.service.tasks.newTask({ title: "画面" });
		run.service.tasks.bindTask(task.id, WORKER);
		expect(() =>
			run.service.memberWords.instruct(task.id, "見て ![](logo.svg)", [
				{ name: "logo.svg", bytes: SVG },
			]),
		).toThrow(/logo\.svg は PNG、JPEG、GIF、WebP の画像ではありません/u);
		expect(run.store.task(task.id)?.instruction).toBeUndefined();
		expect(() => kept(run, "tasks", task.id)).toThrow();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
	});

	it("an instruction's wait with it across a restart, and go when it goes", () => {
		const dir = makeTempDir("pictures-held-");
		const first = world({ store: TaskStore.load(dir).store });
		const task = first.service.tasks.newTask({ title: "画面" });
		first.service.tasks.bindTask(task.id, WORKER);
		first.status(WORKER, "working");
		// The person talks with the member: DevHub's words wait.
		first.service.directTalk.setDirectTalk(WORKER, true);
		first.service.memberWords.instruct(task.id, "これを見て ![](shot.png)", [
			shot,
		]);
		const paths = kept(first, "tasks", task.id);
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
		const told = second.to.filter(
			(one) => one.agent === WORKER && one.text.includes("これを見て"),
		);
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
		const busy = run.service.tasks.newTask({ title: "動いている" });
		run.service.tasks.bindTask(busy.id, OTHER);
		run.status(OTHER, "working");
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
		run.service.memberWords.instruct(
			task.id,
			"続きをこの画面から ![](shot.png)",
			[shot],
		);
		await loopTurn();
		expect(starts).toEqual([]);
		const paths = kept(run, "tasks", task.id);
		expect(run.store.task(task.id)?.instruction?.[0]?.pictures).toEqual(paths);
		// Where they are kept is main's: no page and no command is told.
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).instruction?.[0],
		).not.toHaveProperty("pictures");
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

	const raiseOn = (run: ReturnType<typeof world>, title: string) => {
		const task = run.service.tasks.newTask({ title });
		run.service.tasks.bindTask(task.id, WORKER);
		return run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title,
			markdown: BODY,
		});
	};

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
		const paths = kept(run, "escalations", one.id);
		expect(paths).toEqual([expect.stringMatching(/answer-\d+-1\.png$/u)]);
		expect(run.to.filter((each) => each.agent === WORKER)).toEqual([]);
		const told = answerDeliveries(run, one.id);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		expect(told[0]!.text).toContain("マスターの添付画像 1 枚");
	});

	it("an option pressed with pictures sends both: the option, and the pictures as its supplement", async () => {
		const run = world({ strictContact: true });
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: { ...REC, option: "A 案" },
			taskId: task.id,
			agentId: WORKER,
			title: "どちら",
			markdown: BODY,
			options: ["A 案", "B 案"],
		});
		await nextMoment();
		await run.service.answers.give(one.id, "![](shot.png)", "B 案", [shot]);
		await nextMoment();
		const told = run.to.filter((each) => each.agent === ORCH && each.pictures);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(kept(run, "escalations", one.id));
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
		const paths = kept(first, "escalations", one.id);
		first.store.flush();
		const raw = readFileSync(join(dir, TASKS_FILE), "utf8");
		expect(raw).toContain(paths[0]!);
		// The bytes are kept once, in the folder: never in the file.
		expect(raw).not.toContain(Buffer.from(PNG).toString("base64"));
		const second = world({ store: TaskStore.load(dir).store });
		await nextMoment();
		const told = answerDeliveries(second, one.id);
		expect(told).toHaveLength(1);
		expect(told[0]!.pictures).toEqual(paths);
		// Its save written now, not into the folder once it is removed.
		second.store.flush();
	});

	it("refuses pictures where no model reads them: 「完了」 on a done closes by rule", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const done = await run.service.endings.finishTask(task.id, {
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		const one = done.escalation!;
		await expect(
			run.service.answers.give(one.id, "完了 ![](shot.png)", "完了", [shot]),
		).rejects.toThrow(
			/「完了」は DevHub が決まったとおりに済ませるので、画像はだれにも読まれません/u,
		);
		// Put back as it was: still open, the task not closed, nothing kept.
		expect(run.service.escalations.byId(one.id)?.answer).toBeUndefined();
		expect(run.store.task(task.id)).toBeDefined();
		expect(() => kept(run, "escalations", one.id)).toThrow();
		// 直してほしい goes to the leader: pictures go with it.
		await run.service.answers.give(
			one.id,
			"ここが違う ![](shot.png)",
			"直してほしい",
			[shot],
		);
		expect(kept(run, "escalations", one.id)).toHaveLength(1);
	});

	it("keeps pictures on an answer to a CLI's question for the leader, like every answer's (none goes straight to the CLI)", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = {
			request: requestId("q1"),
			questions: [
				aQuestion({
					id: "方式",
					header: "方式",
					text: "どちら?",
					options: [{ label: "一括", description: "", preview: undefined }],
					allowsOther: true,
				}),
			],
		} satisfies QuestionAsk;
		run.status(WORKER, "waiting");
		const asked = run.service.cliAsks.forwardQuestion(WORKER, "q1", undefined);
		await run.service.answers.give(asked.id, "一括 ![](shot.png)", "一括", [
			shot,
		]);
		expect(kept(run, "escalations", asked.id)).toHaveLength(1);
		expect(run.service.escalations.byId(asked.id)?.answer?.option).toBe("一括");
	});

	it("refuses pictures their words do not place, or two of one name, keeping and sending nothing", async () => {
		const run = world({ strictContact: true });
		const task = run.service.tasks.newTask({ title: "画面" });
		run.service.tasks.bindTask(task.id, WORKER);
		expect(() =>
			run.service.memberWords.instruct(task.id, "この崩れを直して", [shot]),
		).toThrow(/shot\.png/u);
		expect(() =>
			run.service.memberWords.instruct(task.id, "![](shot.png)", [shot, shot]),
		).toThrow(/shot\.png/u);
		expect(() => kept(run, "tasks", task.id)).toThrow();
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		const one = raiseOn(run, "移行");
		await expect(
			run.service.answers.give(one.id, "この画面のとおりに", undefined, [shot]),
		).rejects.toThrow(/shot\.png/u);
		expect(run.service.escalations.byId(one.id)?.answer).toBeUndefined();
	});

	it("points each placed picture at its kept copy in the words that go", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "画面" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		await nextMoment();
		run.service.memberWords.instruct(
			task.id,
			"ここ ![崩れ](shot.png) を直して",
			[shot],
		);
		await nextMoment();
		const [path] = kept(run, "tasks", task.id);
		const told = run.to.filter(
			(one) => one.agent === WORKER && one.text.includes("を直して"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(`![崩れ](<${path!}>)`);
		expect(told[0]!.text).not.toContain("](shot.png)");
	});
});

describe("an instruction beside an open question (docs/orchestrator.md, 「The task popover's composer」)", () => {
	const raise = (run: ReturnType<typeof world>) => {
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			agentId: WORKER,
			title: "進めてよいか",
			markdown: BODY,
		});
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
		const told = run.to.filter(
			(each) =>
				each.agent === WORKER && each.text.includes("その前にテストを足して"),
		);
		expect(told).toHaveLength(1);
		expect(run.service.escalations.byId(one.id)?.withdrawn).toBeDefined();
		await expect(run.service.answers.give(one.id, "よい")).rejects.toThrow(
			/取り下げられた/u,
		);
		await nextMoment();
	});
});
