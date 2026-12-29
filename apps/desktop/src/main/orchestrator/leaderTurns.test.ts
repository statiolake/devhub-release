import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { FORK_CAP, SAVING_FORK_CAP } from "../../model/orchestratorModes.js";
import { FAILED_HOLD_MS, FORK_TURN_WAIT_MS } from "./forks.js";
import { answeredNext } from "./eventWords.js";
import { boardEscalations } from "../../ipc/boardReading.js";
import { charterFor } from "./orchestratorCharter.js";
import { describe, expect, it } from "vitest";
import { bothRead } from "../../model/refusal.js";
import { INJECTED_TEXTS } from "../../model/injectedTexts.js";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";
import { RETRY_AFTER_MS } from "../../model/failedAct.js";
import {
	newAgent,
	withoutMemory,
	noticesOf,
	readBack,
	ORCH,
	WORKER,
	OTHER,
	stalls,
	failures,
	retries,
	world,
	REC,
	BODY,
	H,
	MIN,
	forkWorld,
	asks,
} from "./orchestratorWorld.testKit.js";

/** The heading over the master's words in the main leader's copy of an answer. */
const LEADER_WORDS_HEAD = INJECTED_TEXTS.answered_words.text;

describe("DevHub's version", () => {
	it("tells the main leader no version is recorded, the fact alone", () => {
		const store = TaskStore.inMemory();
		const run = world({ store, version: () => "1.1" });
		expect(store.devhubVersion).toBe("1.1");
		expect(run.to[0]?.agent).toBe(ORCH);
		expect(run.to[0]?.text).toContain(
			"前回の DevHub のバージョンが記録されていません (現在 1.1)。",
		);
		expect(run.to[0]?.text).not.toContain("見直して");
	});

	it("tells the leader the version changed, the fact alone, when it changes: what to review is the charter's", () => {
		const store = TaskStore.inMemory();
		store.setDevhubVersion("1.0");
		const run = world({ store, version: () => "1.1" });
		expect(store.devhubVersion).toBe("1.1");
		expect(run.to[0]?.agent).toBe(ORCH);
		expect(run.to[0]?.text).toContain("DevHub が 1.0 → 1.1 に更新されました。");
		// The fact alone: what to do is the charter's, told once at every start.
		expect(run.to[0]?.text).not.toContain("見直して");
		expect(charterFor("fork", "devhub")).toContain(
			"開いているタスクの困りごと (trouble N) を読み",
		);
		expect(charterFor("fork", "devhub")).toContain(
			"スキル・起動プロンプト・関連設定を見直して",
		);

		const restart = world({ store, version: () => "1.1" });
		expect(restart.to[0]?.text).toContain("[devhub.init]");
		expect(restart.to[0]?.text).not.toContain("見直して");
	});

	it("tells the main leader, once, of the tasks split into one per Issue", () => {
		const dir = makeTempDir("split-");
		const first = TaskStore.load(dir).store;
		first.createTask({ title: "A" }, 1);
		first.flush();
		const path = join(dir, TASKS_FILE);
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			version: number;
			tasks: Record<string, unknown>[];
		};
		// A file from before one controlling Issue: links, the old way, in
		// version 5 at the latest.
		raw.version = 5;
		const { pulls: _pulls, ...old } = raw.tasks[0]!;
		raw.tasks[0] = {
			...old,
			links: [
				"https://github.com/acme/app/issues/1",
				"https://github.com/acme/app/issues/2",
			],
		};
		writeFileSync(path, JSON.stringify(raw));
		const store = TaskStore.load(dir).store;
		const run = world({ store });
		const told = run.to.filter(
			(one) =>
				one.agent === ORCH && one.text.includes("タスクのリンクを直しました"),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain(
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2",
		);
		run.service.leaderTurns.assign(ORCH);
		expect(
			run.to.filter((one) => one.text.includes("タスクのリンクを直しました")),
		).toHaveLength(1);
	});
});

describe("never swallowed: a DevHub bug is the person's, as a rule-based escalation", () => {
	// Saving may cut new work; it must never keep a worker's question from
	// the leader that screens it (it is on no board until then).
	it("in saving, a worker's escalation to screen gets full's handlers, past saving's cap", async () => {
		const { run, started, firsts } = forkWorld();
		run.service.modes.setMode("saving");
		for (const title of ["A", "B", "C"])
			run.service.events.dispatch({ type: "custom.work", text: title });
		await loopTurn();
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await loopTurn();
		expect(started).toHaveLength(SAVING_FORK_CAP);
		const held = run.service.leaderTurns
			.forkList()
			.filter((one) => one.state === "queued");
		expect(held.length).toBeGreaterThan(0);
		expect(held[0]!.held).toEqual({
			kind: "slots_taken",
			running: SAVING_FORK_CAP,
			cap: SAVING_FORK_CAP,
		});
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
		// The loop screens it on its next pass, at full's cap.
		run.service.observe();
		await loopTurn();
		expect(started).toHaveLength(SAVING_FORK_CAP + 1);
		expect(firsts.get(started.at(-1)!)).toContain(`!${String(one.id)}`);
	});

	it("tells the main leader each answer of the master's in one message: the escalation's summary, then the words verbatim under their own heading — never when it carries the answer itself", async () => {
		const { run, started, ends } = forkWorld();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		const toRouter = () => run.to.filter((one) => one.agent === ORCH);
		const told = (id: number) =>
			toRouter().filter(
				(one) =>
					one.text.startsWith(
						`!${String(id)} (%${String(task.id)}) にマスターが答えました。`,
					) || one.text.startsWith(`!${String(id)} 「`),
			);
		// One message: the question is never read without its answer.
		// In words, to a fork: the main leader is told who handles it.
		const words = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q1",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answers.give(words.id, "B 案にして");
		await loopTurn();
		expect(started.length).toBeGreaterThan(0);
		expect(told(words.id).map((one) => [one.text, one.origin])).toEqual([
			[
				expect.stringContaining("答えは別のリーダーの番が受けて動きます"),
				"event",
			],
		]);
		expect(told(words.id)[0]!.text).toMatch(
			new RegExp(`\\n!${String(words.id)} 「B 案にして」\\n\\n[^]*$`, "u"),
		);
		// Last, what the main leader does with the answer.
		expect(
			withoutMemory(told(words.id)[0]!.text).endsWith(answeredNext(words.id)),
		).toBe(true);
		expect(told(words.id)[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(words.id)} 「B 案にして」`,
		);
		// The escalation comes before the words.
		expect(told(words.id)[0]!.text.indexOf("「q1」")).toBeLessThan(
			told(words.id)[0]!.text.indexOf(LEADER_WORDS_HEAD),
		);
		// No screener here: the escalation's own title and body, with no
		// preface saying why.
		expect(told(words.id)[0]!.text).toContain(
			"■ エスカレーションの題と本文\n「q1」",
		);
		expect(told(words.id)[0]!.text).not.toContain("要約がないため");
		expect(told(words.id)[0]!.text).toContain("「q1」");
		// Nothing else of the work reaches it: no fork's summary.
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await loopTurn();
		expect(toRouter().some((one) => one.text.includes("済み"))).toBe(false);
		// No fork took it: the main leader carries the answer (its delivery),
		// so it has it there, once — no copy besides, now or on a later pass.
		const plain = world();
		const other = plain.service.tasks.newTask({ title: "B" });
		plain.service.tasks.bindTask(other.id, WORKER);
		const own = plain.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: other.id,
			title: "q3",
			markdown: BODY,
			agentId: WORKER,
		});
		await plain.service.answers.give(own.id, "C 案にして");
		await loopTurn();
		// The leader's memory that DevHub's first message carries keeps the
		// answer too: a record of it, not a copy.
		const atRouter = plain.to.filter(
			(one) =>
				one.agent === ORCH && withoutMemory(one.text).includes("C 案にして"),
		);
		expect(atRouter).toHaveLength(1);
		expect(atRouter[0]!.text).toMatch(
			new RegExp(`^!${String(own.id)} 「C 案にして」`, "u"),
		);
		expect(
			plain.to.some((one) =>
				one.text.startsWith(
					`!${String(own.id)} (%${String(other.id)}) にマスターが答えました。`,
				),
			),
		).toBe(false);
		// What it does with the answer reaches it in that delivery too, after
		// the words, as DevHub's (an event, the port's default origin,
		// so none is given) — once.
		expect(
			plain.to
				.filter(
					(one) =>
						one.agent === ORCH && one.text.includes(answeredNext(own.id)),
				)
				.map((one) => ({ ...one, text: withoutMemory(one.text) })),
		).toEqual([{ agent: ORCH, text: answeredNext(own.id) }]);
		expect(plain.store.escalation(own.id)?.leaderTold).toBeDefined();
		expect(plain.store.escalation(own.id)?.leaderCopy).toBeUndefined();
		plain.service.observe();
		await loopTurn();
		expect(
			plain.to.filter(
				(one) =>
					one.agent === ORCH && withoutMemory(one.text).includes("C 案にして"),
			),
		).toHaveLength(1);
	});

	it("sends the main leader an answer's copy once: the answer said again to another leader turn after a restart sends no second copy", async () => {
		const { run, started } = forkWorld();
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "q",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answers.give(one.id, "B 案にして");
		await loopTurn();
		expect(started.length).toBeGreaterThan(0);
		const copiesIn = (where: ReturnType<typeof world>) =>
			where.to.filter(
				(each) =>
					each.agent === ORCH &&
					each.text.startsWith(
						`!${String(one.id)} (%${String(task.id)}) にマスターが答えました。`,
					),
			);
		expect(copiesIn(run)).toHaveLength(1);
		expect(run.store.escalation(one.id)?.leaderTold).toBeDefined();
		// A restart before the fork's turn ended: the answer is due again and
		// goes to a new leader turn; the main leader has it already.
		const again = forkWorld({ store: readBack(run), start: run.clock.now() });
		for (let pass = 0; pass < 3; pass += 1) {
			again.run.service.observe();
			await loopTurn();
		}
		expect(again.started.length).toBeGreaterThan(0);
		expect(
			[...again.firsts.values()].some((text) => text.includes("B 案にして")),
		).toBe(true);
		expect(copiesIn(again.run)).toEqual([]);
	});

	it("tells the main leader the screener's summary of an answered escalation, kept from its verdict: no second step at answer time; with none, the escalation itself in its place", async () => {
		const prompts: string[] = [];
		// Forks carry the answers: the main leader is told them by the copy.
		const { run } = forkWorld({
			purposes: { quick_text: ["quick"] },
			screener: () =>
				Promise.resolve(
					"master\n本番への作用で取り消せない\n要約:\n本番 DB の移行を今夜するか。選択肢: 今夜 / 来週",
				),
			summarize: (prompt) => {
				prompts.push(prompt);
				return Promise.resolve("x");
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const first = run.service.escalations.raise({
			origin: "member",
			kind: "question",
			recommendation: { ...REC, reversible: false },
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
			agentId: WORKER,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await nextMoment();
		}
		// Kept on the escalation, internal: never on the person's board.
		expect(run.store.escalation(first.id)?.summary).toBe(
			"本番 DB の移行を今夜するか。選択肢: 今夜 / 来週",
		);
		const wire = boardEscalations(run.service.board.wire()).find(
			(one) => one.id === first.id,
		);
		expect(JSON.stringify(wire)).not.toContain("本番 DB の移行を今夜するか");
		await run.service.answers.give(first.id, "今夜で");
		run.service.observe();
		await nextMoment();
		await nextMoment();
		// No summary step at answer time.
		expect(prompts.some((one) => one.includes("今夜移行するか"))).toBe(false);
		expect(
			run.to.some(
				(one) =>
					one.agent === ORCH &&
					one.origin === "event" &&
					one.text.includes(
						"■ エスカレーションの要約 (スクリーナーが作成)\n本番 DB の移行を今夜するか。選択肢: 今夜 / 来週",
					) &&
					one.text.includes(
						`${LEADER_WORDS_HEAD}\n!${String(first.id)} 「今夜で」`,
					),
			),
		).toBe(true);
		// One the screener never read (the leader's own): never dropped — the
		// escalation's title and body, saying why.
		run.routerDone();
		const later = run.service.tasks.newTask({ title: "告知" });
		run.service.tasks.bindTask(later.id, OTHER);
		const second = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: later.id,
			title: "来週に延ばすか",
			markdown: BODY,
			agentId: OTHER,
		});
		await run.service.answers.give(second.id, "延ばさない");
		run.service.observe();
		await nextMoment();
		await nextMoment();
		const instead = run.to.filter(
			(one) =>
				one.agent === ORCH &&
				one.text.startsWith(
					`!${String(second.id)} (%${String(later.id)}) にマスターが答えました。`,
				),
		);
		expect(instead).toHaveLength(1);
		expect(instead[0]!.text).toContain("■ エスカレーションの題と本文\n");
		expect(instead[0]!.text).not.toContain("スクリーナーを通っていない");
		expect(instead[0]!.text).toContain("「来週に延ばすか」");
		expect(instead[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(second.id)} 「延ばさない」`,
		);
		expect(
			run.logs.some((line) => line.includes("no summary for the main leader")),
		).toBe(true);
	});

	it("keeps the main leader's copy of an answer owed on the escalation until it goes: a restart delivers it once, with the screener's summary kept in the tasks file", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
		});
		run.store.setScreener(
			one.id,
			{ at: run.clock.now(), verdict: "master", reason: "本番への作用" },
			"本番 DB の移行を今夜するか",
		);
		// As a restart finds it: answered, its copy owed.
		run.store.setLeaderCopy(one.id, {
			who: "答えは別のリーダーの番が受けて動きます (中継は要りません)。",
			words: [{ text: "今夜で" }],
		});
		// The tasks file keeps it owed, with the summary; the restart's own
		// start delivers it.
		const file = readBack(run);
		expect(file.escalation(one.id)?.leaderCopy).toBeDefined();
		expect(file.escalation(one.id)?.summary).toBe("本番 DB の移行を今夜するか");
		const again = world({ store: file, start: run.clock.now() });
		for (let pass = 0; pass < 3; pass += 1) {
			again.service.observe();
			await nextMoment();
		}
		const copies = () =>
			again.to.filter(
				(each) =>
					each.agent === ORCH &&
					each.text.startsWith(
						`!${String(one.id)} (%${String(task.id)}) にマスターが答えました。`,
					),
			);
		expect(copies()).toHaveLength(1);
		expect(copies()[0]!.text).toContain(
			"■ エスカレーションの要約 (スクリーナーが作成)\n本番 DB の移行を今夜するか",
		);
		// The words recorded with the copy, under it in the same message.
		expect(copies()[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(one.id)} 「今夜で」`,
		);
		expect(again.store.escalation(one.id)?.leaderCopy).toBeUndefined();
		expect(again.store.escalation(one.id)?.leaderTold).toBe(again.clock.now());
		// Delivered, it is owed no more: later passes send nothing again.
		again.service.observe();
		await nextMoment();
		expect(copies()).toHaveLength(1);
	});

	it("delivers an owed copy with no screener's summary with the escalation's own title and body, saying why", async () => {
		const run = world({ purposes: {} });
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
		});
		// The screener failed on it: no summary.
		run.store.setScreener(one.id, {
			at: run.clock.now(),
			verdict: "failed",
			reason: bothRead("スクリーナーが何も答えなかった"),
		});
		// As a restart finds it: answered, its copy owed.
		run.store.setLeaderCopy(one.id, {
			who: "答えは別のリーダーの番が受けて動きます (中継は要りません)。",
			words: [{ text: "今夜で" }],
		});
		run.service.observe();
		await nextMoment();
		const told = run.to.filter(
			(each) =>
				each.agent === ORCH &&
				each.text.startsWith(`!${String(one.id)} (%${String(task.id)})`),
		);
		expect(told).toHaveLength(1);
		expect(told[0]!.text).toContain("■ エスカレーションの題と本文\n");
		// Why there is no summary is the log's, not the leader's.
		expect(told[0]!.text).not.toContain("スクリーナーが何も答えなかった");
		expect(told[0]!.text).toContain("「今夜移行するか」");
		expect(told[0]!.text).toContain(
			`${LEADER_WORDS_HEAD}\n!${String(one.id)} 「今夜で」`,
		);
		expect(run.store.escalation(one.id)?.leaderCopy).toBeUndefined();
	});

	it("keeps a task a handler made its own until its pass ends: never 放置 to another handler meanwhile", async () => {
		const { run, started, ends } = forkWorld();
		run.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		await loopTurn();
		expect(started).toHaveLength(1);
		// (The router's own init turn took the first key.)
		expect(run.service.leaderTurns.forkContext(started[0]!)).toMatchObject({
			role: "handler",
			delivery: "fork-2",
			timer: true,
		});
		run.status(started[0]!, "working");
		// The fork makes the timer's task; before it gives it an owner...
		const made = run.service.tasks.newTask(
			{ title: "Slack を読む", ephemeral: true },
			"fork-2",
		);
		await loopTurn();
		run.later(1_000);
		await loopTurn();
		// ...the task is the fork's (確認中), and nothing about it goes elsewhere.
		expect(run.service.states.all().get(made.id)?.kind).toBe("checking");
		expect(started).toHaveLength(1);
		// The fork's pass ends with the task still ownerless: the loop hands
		// it to a leader to start a member — never left 放置.
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await loopTurn();
		await loopTurn();
		run.later(1_000);
		await loopTurn();
		expect(run.service.states.all().get(made.id)?.kind).not.toBe("neglected");
		expect(started).toHaveLength(2);
	});

	it("keeps a task the router made its own until its turn ends; a timer sent to it lets it make an ephemeral one", async () => {
		const run = world();
		expect(run.service.leaderTurns.routerContext()).toEqual({ role: "router" });
		run.service.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "1h",
			source: "settings",
		});
		await loopTurn();
		expect(run.service.leaderTurns.routerContext()).toEqual({
			role: "router",
			timer: true,
		});
		run.status(ORCH, "working");
		const made = run.service.tasks.newTask({ title: "Slack を読む" }, "router");
		const aboutIt = () =>
			run.to.filter(
				(one) =>
					one.agent === ORCH &&
					one.text.includes("task.notice") &&
					one.text.includes(`%${String(made.id)}`),
			);
		await loopTurn();
		expect(run.service.states.all().get(made.id)?.kind).toBe("checking");
		expect(aboutIt()).toEqual([]);
		run.status(ORCH, "idle");
		await loopTurn();
		// Its turn over and the task still ownerless: the loop says it to the
		// leader, to start a member — never 放置.
		expect(run.service.states.all().get(made.id)?.kind).not.toBe("neglected");
		expect(aboutIt()).toHaveLength(1);
		// Its turn on the timer is over: a later turn makes no ephemeral task.
		expect(run.service.leaderTurns.routerContext()).toEqual({ role: "router" });
	});

	it("a plan review queued while on does not start once the mode is off: it goes with the turn-on", async () => {
		const { run, started, ends, firsts } = forkWorld();
		run.status(ORCH, "working");
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		for (const name of ["a", "b", "c", "d", "e"])
			run.service.events.dispatch({ type: `custom.${name}`, text: name });
		await loopTurn();
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await loopTurn();
		expect(started).toHaveLength(FORK_CAP);
		// Due while every leader slot is taken: it waits in the queue.
		run.pass(31 * MIN);
		run.later(0);
		await loopTurn();
		const reviews = () =>
			started.filter((id) => firsts.get(id)!.includes("[timer.review_plan]"));
		expect(
			run.service.leaderTurns
				.forkList()
				.filter(
					(one) => one.state === "queued" && one.label === "計画の見直し",
				),
		).toHaveLength(1);
		run.service.modes.setMode("off");
		// A slot frees while off: the review does not take it.
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await loopTurn();
		run.pass(2 * H);
		await loopTurn();
		expect(reviews()).toEqual([]);
		// On: it goes, once.
		run.service.modes.setMode("full");
		await loopTurn();
		expect(reviews()).toHaveLength(1);
	});

	it("forks a delivery while the router is in a turn of its own", async () => {
		const { run, started } = forkWorld();
		run.status(ORCH, "working");
		run.service.events.dispatch({ type: "custom.a", text: "a" });
		await loopTurn();
		expect(started).toHaveLength(1);
	});

	it("starts the next waiting fork the moment one ends, the router in a turn", async () => {
		const { run, started, ends } = forkWorld();
		run.status(ORCH, "working");
		for (const name of ["a", "b", "c", "d", "e", "f"])
			run.service.events.dispatch({ type: `custom.${name}`, text: name });
		await loopTurn();
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await loopTurn();
		expect(started).toHaveLength(FORK_CAP);
		run.status(started[0]!, "working");
		run.status(started[0]!, "idle");
		ends.get(started[0]!)!("済み");
		await loopTurn();
		expect(started).toHaveLength(FORK_CAP + 1);
	});

	it("forks a pinned task's delivery while the router is in a turn, past the cap, as an ordinary one does", async () => {
		const { run, started } = forkWorld();
		run.status(ORCH, "working");
		for (const name of ["a", "b", "c", "d", "e", "f"])
			run.service.events.dispatch({ type: `custom.${name}`, text: name });
		await loopTurn();
		// The first fork's first response is read: the rest start with it.
		run.service.observe();
		await loopTurn();
		// The cap is full and "f" waits.
		expect(started).toHaveLength(FORK_CAP);
		const pinned = run.service.tasks.newTask({ title: "P" });
		run.service.tasks.setPinned(pinned.id, true);
		run.service.events.dispatch({
			type: "task.notice",
			task: { id: pinned.id, title: "P" },
			text: "メンバーを付けるか",
			conditions: [
				{
					subject: `task ${String(pinned.id)}`,
					kind: "start_member",
					marks: "none",
					text: "メンバーを付けるか",
				},
			],
		});
		await loopTurn();
		expect(started).toHaveLength(FORK_CAP + 1);
	});
});

describe("the loop (docs/orchestrator.md, 「The loop」)", () => {
	// DevHub's own failures of `kind` on the アプリ内通知: their keys.
	const routerFailures = (run: ReturnType<typeof world>, kind: string) =>
		[...run.notices.keys()].filter((key) =>
			key.startsWith(`orchestrator:step:${kind}:`),
		);

	it("leaves no router turn open for good: words it is silent on for SILENT_TURN_MS are said again on that rung; silent again, the task is before the person, one report for as long as it stands", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The router stays listed and idle: it never takes the turn up.
		for (let minute = 0; minute < 9; minute += 1) run.later(61_000);
		expect(failures(run, task.id)).toEqual([]);
		run.later(61_000);
		// Nobody read it: its rung marked failed, kept on the task.
		expect(failures(run, task.id)).toEqual([["leader_turn", 1]]);
		expect(noticesOf(run, task.id)[0]!.rungs).toMatchObject([
			{ to: "leader", failed: true },
		]);
		// Told on that rung again at its time.
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(2);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		expect(stalls(run)).toEqual([]);
		for (let minute = 0; minute < 11; minute += 1) run.later(61_000);
		expect(stalls(run)).toEqual([[task.id, "failed leader_turn"]]);
		for (let minute = 0; minute < 60; minute += 1) run.later(61_000);
		expect(run.service.troubles.all()).toHaveLength(1);
		// About no task (its init, never taken either): on the アプリ内通知.
		expect(routerFailures(run, "router_turn_unseen").join()).not.toContain("%");
		// The router back at work on the next one: counted once that turn is
		// over, and the report is over with it.
		const said = asks(run, task.id).length;
		for (
			let minute = 0;
			minute < 60 && asks(run, task.id).length === said;
			minute += 1
		)
			run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(said + 1);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)[0]!.rungs).toMatchObject([{ to: "leader" }]);
		expect(noticesOf(run, task.id)[0]!.rungs![0]!.failed).toBeUndefined();
		run.later(1_000);
		expect(failures(run, task.id)).toEqual([]);
		expect(stalls(run)).toEqual([]);
	});

	it.each(["a pinned task's notice", "the person's request"])(
		"off, a turn the router is silent on is watched as on: %s is said again, and silent again, the task is before the person",
		(what) => {
			const run = world();
			run.service.modes.setMode("off");
			const pinned = what === "a pinned task's notice";
			const task = pinned
				? run.service.tasks.newTask({ title: "誰もいない" })
				: run.service.leaderTurns.request("ログを見て");
			if (pinned) run.service.tasks.setPinned(task.id, true);
			run.service.observe();
			const said = () =>
				pinned
					? asks(run, task.id).length
					: run.sent.filter((one) => one.includes("ログを見て")).length;
			expect(said()).toBe(1);
			for (let minute = 0; minute < 10; minute += 1) run.later(61_000);
			expect(failures(run, task.id)).toEqual([["leader_turn", 1]]);
			expect(stalls(run)).toEqual([]);
			run.later(61_000);
			expect(said()).toBe(2);
			for (let minute = 0; minute < 11; minute += 1) run.later(61_000);
			expect(stalls(run)).toEqual([[task.id, "failed leader_turn"]]);
			expect(run.service.troubles.all().at(-1)?.markdown).toContain(
				"Orchestrator を開いて、リーダーが入力を受け付けるか",
			);
		},
	);

	it("off, a notice sent before the turn-off that the router never takes is said on its task, not sent again until on", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		run.service.modes.setMode("off");
		for (let minute = 0; minute < 60; minute += 1) run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(failures(run, task.id)).toEqual([["leader_turn", 1]]);
		expect(noticesOf(run, task.id)[0]!.rungs).toMatchObject([
			{ to: "leader", failed: true },
		]);
		// Said where the task is, as held: no line of it names a next try.
		const wire = () => run.service.board.taskWire(run.store.task(task.id)!);
		expect(wire()).toMatchObject({
			state: { kind: "waiting", on: { kind: "off" } },
			retry: { act: "leader_turn", held: true },
		});
		// The same while the task waits on the person for something else (the
		// leader's look at the report, silent too, over).
		run.service.troubles.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "CLI が変",
			markdown: "body",
			origin: "member",
			raisedBy: OTHER,
		});
		for (let minute = 0; minute < 12; minute += 1) run.later(61_000);
		expect(wire()).toMatchObject({
			state: { kind: "answer" },
			retry: { act: "leader_turn", held: true },
		});
		// Pinned, it is tried again though off: held no more.
		run.service.tasks.setPinned(task.id, true);
		expect(wire().retry?.held).toBeUndefined();
		run.service.tasks.setPinned(task.id, false);
	});

	it("off, a notice nobody took goes again on the turn-on; a report on it that was open says so in place of a time", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		for (let minute = 0; minute < 22; minute += 1) run.later(61_000);
		expect(stalls(run)).toEqual([[task.id, "failed leader_turn"]]);
		const words = () => run.service.troubles.all().at(-1)!.markdown;
		expect(words()).toMatch(/- 次は \d\d:\d\d に試す/u);
		run.service.modes.setMode("off");
		// A turn sent before the turn-off runs out first.
		for (let minute = 0; minute < 12; minute += 1) run.later(61_000);
		expect(stalls(run)).toEqual([[task.id, "failed leader_turn"]]);
		expect(words()).toContain("オンにすると、また伝えます");
		expect(words()).not.toContain("- 次は ");
		const said = asks(run, task.id).length;
		for (let minute = 0; minute < 40; minute += 1) run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(said);
		run.service.modes.setMode("full");
		run.later(1_000);
		expect(asks(run, task.id)).toHaveLength(said + 1);
	});

	it("counts the router at work on its turn only once its words were taken", async () => {
		const takes: ((sent: boolean) => void)[] = [];
		const run = world({
			taken: (agent) =>
				agent === ORCH
					? new Promise<boolean>((done) => takes.push(done))
					: undefined,
		});
		// The person's own turn with the router runs.
		run.status(ORCH, "working");
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		// The person's turn ends; the leader's words are still queued.
		run.status(ORCH, "idle");
		expect(run.service.states.all().get(task.id)?.kind).toBe("checking");
		run.later(61_000);
		expect(asks(run, task.id)).toHaveLength(1);
		// Taken: at work on them, then done — the leader's rung told.
		for (const take of takes.splice(0)) take(true);
		await nextMoment();
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)[0]!.rungs?.map((one) => one.to)).toEqual([
			"leader",
		]);
		expect(routerFailures(run, "router_turn_unseen")).toEqual([]);
	});

	it("the router's words never taken: the turn closed at once, said again at its time, and before the person after the third", async () => {
		const run = world({
			taken: (agent) => (agent === ORCH ? Promise.resolve(false) : undefined),
		});
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.service.observe();
		expect(asks(run, task.id)).toHaveLength(1);
		await nextMoment();
		expect(failures(run, task.id)).toEqual([["leader_turn", 1]]);
		// The leader's start (no task) is a failure of its own.
		expect(routerFailures(run, "router_turn_lost")).toHaveLength(1);
		run.later(1_000);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(stalls(run)).toEqual([]);
		await retries(run, 1, 2);
		expect(asks(run, task.id)).toHaveLength(3);
		expect(stalls(run)).toEqual([[task.id, "failed leader_turn"]]);
	});

	it.each(["seen gone first", "words dropped first"])(
		"says no failure when the person stops the router with words of it not taken (%s): one log, the turn closed",
		async (order) => {
			const takes: ((taken: boolean) => void)[] = [];
			const run = world({
				taken: (agent) =>
					agent === ORCH
						? new Promise<boolean>((resolve) => {
								takes.push(resolve);
							})
						: undefined,
			});
			const a = run.service.tasks.newTask({ title: "A" });
			const b = run.service.tasks.newTask({ title: "B" });
			run.service.observe();
			expect(asks(run, a.id)).toHaveLength(1);
			expect(asks(run, b.id)).toHaveLength(1);
			expect(takes.length).toBeGreaterThanOrEqual(2);
			const at = run.agents.findIndex((one) => one.id === ORCH);
			const [router] = run.agents.splice(at, 1);
			if (order === "seen gone first") run.later(1_000);
			for (const take of takes.splice(0)) take(false);
			await nextMoment();
			run.later(1_000);
			await nextMoment();
			expect(routerFailures(run, "router_turn_lost")).toEqual([]);
			expect(run.service.troubles.all()).toEqual([]);
			expect(run.logs.join("\n")).toContain("its session is gone");
			// Never taken: not counted — said again once a router is there,
			// as after a restart.
			for (const id of [a.id, b.id]) {
				expect(noticesOf(run, id)).toMatchObject([{ kind: "start_member" }]);
				expect(noticesOf(run, id)[0]!.rungs).toBeUndefined();
			}
			run.agents.splice(at, 0, router!);
			run.later(61_000);
			await nextMoment();
			expect(asks(run, a.id)).toHaveLength(2);
			expect(asks(run, b.id)).toHaveLength(2);
			for (const take of takes.splice(0)) take(true);
			await nextMoment();
			run.status(ORCH, "working");
			run.status(ORCH, "idle");
			for (const id of [a.id, b.id])
				expect(noticesOf(run, id)[0]!.rungs?.map((one) => one.to)).toEqual([
					"leader",
				]);
		},
	);

	it("a one-off a router turn carried, its router gone before it took the words: kept, said to the next turn, gone once that is over", async () => {
		let take = false;
		const run = world({
			taken: (agent) =>
				agent === ORCH && !take
					? new Promise<boolean>(() => undefined)
					: undefined,
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.directTalk.setDirectTalk(WORKER, true);
		run.service.directTalk.setDirectTalk(WORKER, false);
		await nextMoment();
		// The member's turn on the words it is left with: the task is
		// active till it ends.
		run.status(WORKER, "working");
		run.status(WORKER, "idle");
		await nextMoment();
		const told = () =>
			run.sent.filter(
				(text) =>
					text.includes(`[task.notice] %${String(task.id)}`) &&
					text.includes("direct_talk"),
			);
		expect(told()).toHaveLength(1);
		const at = run.agents.findIndex((one) => one.id === ORCH);
		const [router] = run.agents.splice(at, 1);
		run.later(1_000);
		await nextMoment();
		expect(noticesOf(run, task.id)).toMatchObject([{ kind: "direct_talk" }]);
		expect(noticesOf(run, task.id)[0]!.rungs).toBeUndefined();
		take = true;
		run.agents.splice(at, 0, router!);
		run.later(61_000);
		await nextMoment();
		expect(told()).toHaveLength(2);
		run.status(ORCH, "working");
		run.status(ORCH, "idle");
		expect(noticesOf(run, task.id)).toEqual([]);
	});

	it.each(["waiting for a fork's slot", "in a failed fork's hold"] as const)(
		"a one-off notice (direct_talk) reaches a leader, %s: it never goes stale",
		async (where) => {
			const started: AgentId[] = [];
			const firsts: string[] = [];
			const ends = new Map<string, (over: boolean) => void>();
			const hold = where === "in a failed fork's hold";
			let failing = hold;
			// The first messages of the forks that failed: not a turn that ended.
			let failed = 0;
			let ready = false;
			const listed = (id: AgentId) => {
				run.agents.push({
					id,
					name: "fork",
					workspaceId: aWorkspaceId("w"),
					status: "idle",
					close: "idle",
					presentation: "gui",
				});
			};
			const run: ReturnType<typeof world> = world({
				managed: true,
				forks: {
					problem: () => undefined,
					start: (request) => {
						firsts.push(request.text);
						const id = anAgentId(`f${String(started.length)}${"0".repeat(30)}`);
						started.push(id);
						if (ready) listed(id);
						return Promise.resolve(id);
					},
					finished: (id) =>
						hold && failing
							? Promise.resolve({ over: false, text: undefined })
							: new Promise((done) => {
									ends.set(id, (over) => {
										done({ over, text: over ? "済み" : undefined });
									});
								}),
					close: () => undefined,
				},
			});
			ready = true;
			for (const id of started) listed(id);
			const task = run.service.tasks.newTask({ title: "話し終えた" });
			run.service.tasks.bindTask(task.id, WORKER);
			run.status(WORKER, "working");
			await loopTurn();
			if (!hold) {
				// Every slot taken: what comes next waits.
				run.status(ORCH, "working");
				for (const name of ["a", "b", "c", "d", "e"])
					run.service.events.dispatch({ type: `custom.${name}`, text: name });
				await loopTurn();
			}
			run.service.directTalk.setDirectTalk(WORKER, true);
			run.service.directTalk.setDirectTalk(WORKER, false);
			await loopTurn();
			// The member's turn on the words it is left with ends: nobody at
			// work on the task, the one-off is due.
			run.status(WORKER, "idle");
			await loopTurn();
			run.later(1_000);
			await loopTurn();
			if (hold)
				for (let look = 0; look < 4; look += 1) {
					run.pass(FORK_TURN_WAIT_MS);
					await loopTurn();
				}
			for (let round = 0; round < 6; round += 1) {
				if (hold) run.pass(FAILED_HOLD_MS);
				else
					for (const id of [...started]) {
						run.status(id, "working");
						run.status(id, "idle");
						ends.get(id)?.(true);
						ends.delete(id);
					}
				await loopTurn();
				run.later(1_000);
				await loopTurn();
			}
			// A failed fork's first message is not a turn that ended: what it
			// held stays due, the one-off with it. The failure is kept on the
			// task, never raised to the board; the passes say it again.
			if (hold) {
				expect(run.logs.join("\n")).toContain("leader_turn failed");
				expect(
					escalationsShown(run.service).filter(
						(each) => each.origin === "devhub",
					),
				).toEqual([]);
				failing = false;
				failed = firsts.length;
				for (let round = 0; round < 6; round += 1) {
					for (const id of [...started]) {
						run.status(id, "working");
						run.status(id, "idle");
						ends.get(id)?.(true);
						ends.delete(id);
					}
					run.routerDone();
					await loopTurn();
					run.later(RETRY_AFTER_MS.at(-1)!);
					await loopTurn();
				}
			}
			const told = [
				...firsts.slice(failed),
				...run.to.filter((one) => one.agent === ORCH).map((one) => one.text),
			].filter((text) => text.includes("direct_talk"));
			expect(told.length, run.logs.join("\n")).toBeGreaterThan(0);
		},
	);

	it.each(["alone", "beside a deadline passed"] as const)(
		"a start_member held in a failed fork never reaches the leader once a start is in flight (%s)",
		async (beside) => {
			const started: AgentId[] = [];
			const run: ReturnType<typeof world> = world({
				runStart: () => new Promise<string>(() => undefined),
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
			const task = run.service.tasks.newTask({ title: "誰もいない" });
			if (beside !== "alone") {
				run.store.setDeadline(
					task.id,
					run.clock.now() + 1_000,
					run.clock.now(),
				);
				run.clock.jump(2_000);
			}
			run.service.observe();
			await loopTurn();
			expect(started).toHaveLength(1);
			// The fork never answers: failed, held for the person.
			for (let look = 0; look < 3; look += 1) {
				run.later(FORK_TURN_WAIT_MS);
				await loopTurn();
			}
			// The leader (or the loop) puts a start in flight meanwhile: the
			// CLI refuses a second one from now on.
			run.service.memberWords.runBackground(task.id, newAgent(task.id));
			expect(() =>
				run.service.memberWords.runBackground(task.id, newAgent(task.id)),
			).toThrow(/にはもう始めているもの/u);
			const at = run.to.length;
			for (let look = 0; look < 4; look += 1) {
				run.pass(FAILED_HOLD_MS);
				await loopTurn();
			}
			run.service.observe();
			await loopTurn();
			expect(
				run.to
					.slice(at)
					.filter(
						(each) => each.agent === ORCH && each.text.includes("start_member"),
					),
			).toEqual([]);
			// A deadline passed beside it is no event (a mark on the board):
			// nothing of it goes to the leader either.
			if (beside !== "alone")
				expect(
					run.to
						.slice(at)
						.filter(
							(each) =>
								each.agent === ORCH && each.text.includes("deadline_passed"),
						),
				).toEqual([]);
		},
	);
});
