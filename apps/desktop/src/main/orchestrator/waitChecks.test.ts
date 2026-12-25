import type { AgentStatus } from "../../model/agentStatus.js";
import { describe, expect, it } from "vitest";
import type { RunningWork } from "../../model/runningWork.js";
import { Refusal } from "../../model/refusal.js";
import { injected } from "../../model/injectedTexts.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import { WAIT_CHECK_MS } from "../../model/waitVerdict.js";
import { troubleOpen } from "../../model/troubles.js";
import {
	readBack,
	ORCH,
	WORKER,
	stalls,
	failures,
	retries,
	world,
	BODY,
} from "./orchestratorWorld.testKit.js";

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("the router running something long", () => {
	const shell = {
		id: "t1",
		where: "background",
		title: "npm test",
	} as const;
	const call = { id: "c1", where: "foreground", title: "sleep 300" } as const;

	function leading(works: readonly RunningWork[], ends = true) {
		let running = works;
		const stopped: RunningWork[] = [];
		const run = world({
			ports: {
				runningWork: () => Promise.resolve(running),
				stopWork: (_agent, work) => {
					stopped.push(work);
					if (ends) running = running.filter((one) => one.id !== work.id);
					return Promise.resolve();
				},
			},
		});
		const pass = async (ms: number) => {
			for (let at = 0; at < ms; at += 10_000) {
				run.pass(10_000);
				await settled();
			}
		};
		return {
			run,
			stopped,
			pass,
			told: () =>
				run.sent.filter((one) => one.includes("DevHub が停止しました")),
		};
	}

	it.each([
		["background", shell],
		["working", call],
	] as const)(
		"%s: is stopped after a minute, and told why",
		async (status, work) => {
			const one = leading([work]);
			one.run.status(ORCH, status);
			await one.pass(50_000);
			expect(one.stopped).toEqual([]);
			await one.pass(60_000);
			expect(one.stopped).toEqual([work]);
			expect(one.told()).toHaveLength(1);
			expect(one.told()[0]).toContain(work.title);
			await one.pass(5 * 60_000);
			expect(one.told()).toHaveLength(1);
			expect(one.run.service.troubles.all()).toEqual([]);
		},
	);

	it("running on what could not be stopped is a 困りごと, over with it", async () => {
		const one = leading([shell], false);
		one.run.status(ORCH, "background");
		await one.pass(4 * 60_000);
		expect(one.stopped).toEqual([shell]);
		expect(one.run.service.troubles.all()).toEqual([
			expect.objectContaining({
				origin: "devhub",
				condition: expect.objectContaining({ kind: "leader_wait" }),
				blocking: false,
			}),
		]);
		one.run.status(ORCH, "idle");
		await one.pass(10_000);
		expect(one.run.service.troubles.all().filter(troubleOpen)).toEqual([]);
	});

	it("waiting on the person is left alone", async () => {
		const one = leading([call]);
		one.run.status(ORCH, "waiting");
		await one.pass(5 * 60_000);
		expect(one.stopped).toEqual([]);
	});
});

describe("the watch on working members: waiting where it should not", () => {
	const settle = () => new Promise((resolve) => setImmediate(resolve));
	function watched(
		reply: string | (() => Promise<string>),
		options: { mode?: "off"; status?: AgentStatus } = {},
	) {
		let activity = "[assistant] 待つ";
		const asked: string[] = [];
		/** The turns DevHub interrupted (`interruptTurn`), by agent. */
		const stops: string[] = [];
		const run = world({
			summarize: (prompt) => {
				asked.push(prompt);
				return typeof reply === "string" ? Promise.resolve(reply) : reply();
			},
			activity: () => activity,
			ports: {
				interruptTurn: (agent) => {
					stops.push(agent);
					return Promise.resolve();
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "A" });
		run.service.tasks.bindTask(task.id, WORKER);
		if (options.mode !== undefined) run.service.modes.setMode(options.mode);
		run.status(WORKER, options.status ?? "working");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("待たずに"),
			);
		const look = async () => {
			run.later(WAIT_CHECK_MS);
			run.service.observe();
			await settle();
		};
		/** DevHub's own 困りごと about this member waiting again. */
		const again = () =>
			run.service.troubles
				.all()
				.filter(troubleOpen)
				.filter((one) => one.title.includes("の待ち方"));
		return {
			again,
			run,
			task,
			asked,
			stops,
			told,
			look,
			change: (text: string) => {
				activity = text;
			},
		};
	}

	it("a turn that only waits on background work: its turn interrupted, its background work left running, then told (the task's instruction) to stop waiting; one outstanding; waiting the same way again is DevHub's 困りごと, not a second interrupt", async () => {
		const w = watched("BACKGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		// Acts first: its turn interrupted; nothing of its background work stopped.
		expect(w.stops).toEqual([WORKER]);
		expect(w.told()).toHaveLength(1);
		const text = w.told()[0]!.text;
		expect(text).toContain("番を中断しました");
		expect(text).toContain("バックグラウンドの作業は止めていません");
		expect(text).toContain("escalation new");
		// A wait that is needed is a 困りごと: the one line every notice ends with.
		expect(text).toContain(injected("trouble_line", { WHAT: "通知" }));
		expect(text).not.toContain("禁止");
		// The verdict is said with the task, as task show says it, and is not kept in it.
		const judged = w.run.store.task(w.task.id)!;
		expect(w.run.service.board.taskWire(judged).waitVerdict).toMatchObject({
			verdict: "background",
			agentId: WORKER,
			interrupted: true,
		});
		expect(judged).not.toHaveProperty("waitVerdict");
		expect(w.run.logs.some((line) => line.includes("wait check"))).toBe(true);
		// Nothing again until it took a turn on it and its transcript moved.
		await w.look();
		expect(w.told()).toHaveLength(1);
		expect(w.again()).toEqual([]);
		// It waits the same way again: not interrupted twice, not told
		// twice; DevHub files a 困りごと with how it waits, why that looks
		// wrong, and the evidence, for the leader and the master to check.
		w.change("[assistant] まだ待つ");
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
		expect(w.stops).toEqual([WORKER]);
		const [report] = w.again();
		expect(report).toMatchObject({ origin: "devhub", blocking: false });
		expect(report!.markdown).toContain("間違った待ち方だと思います");
		expect(report!.markdown).toContain("まだ待つ");
		// Once: still waiting, nothing more is filed.
		w.change("[assistant] さらに待つ");
		await w.look();
		await settle();
		expect(w.again()).toHaveLength(1);
	});

	it("a member told, then found working, is told afresh the next time it waits: no 困りごと", async () => {
		let verdict = "BACKGROUND";
		const w = watched(() => Promise.resolve(verdict));
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
		verdict = "PROGRESS";
		w.change("[tool Edit] src/a.ts");
		await w.look();
		await settle();
		verdict = "BACKGROUND";
		w.change("[assistant] 待つ (2)");
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(2);
		expect(w.again()).toEqual([]);
	});

	it("after a restart, nothing is said twice: a member told is not told again until its transcript moved", async () => {
		const w = watched("BACKGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
		let activity = "[assistant] 待つ";
		const run = world({
			store: readBack(w.run),
			start: w.run.clock.now,
			summarize: () => Promise.resolve("BACKGROUND"),
			activity: () => activity,
			ports: { interruptTurn: () => Promise.resolve() },
		});
		run.status(WORKER, "working");
		const told = () =>
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("待たずに"),
			);
		const look = async () => {
			run.later(WAIT_CHECK_MS);
			run.service.observe();
			await settle();
			await settle();
		};
		run.service.observe();
		await look();
		await look();
		expect(told()).toEqual([]);
		// Its transcript moved and it waits the same way: the telling is
		// remembered across the restart, so this is the second time —
		// DevHub's 困りごと, not a second telling.
		activity = "[assistant] まだ待つ";
		await look();
		expect(told()).toEqual([]);
		expect(
			run.service.troubles
				.all()
				.filter(troubleOpen)
				.filter((one) => one.title.includes("の待ち方")),
		).toHaveLength(1);
	});

	it("a wait its work needs (training, CI) is left alone however long, and judged at every look: once it is not, it is told", async () => {
		let verdict = "NEEDED";
		const w = watched(() => Promise.resolve(verdict), { status: "background" });
		w.run.service.observe();
		for (let look = 1; look <= 6; look += 1) {
			await w.look();
			await settle();
			expect(w.asked).toHaveLength(look);
		}
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
		expect(stalls(w.run)).toEqual([]);
		verdict = "BACKGROUND";
		await w.look();
		await settle();
		expect(w.told()).toHaveLength(1);
	});

	it("a member in a blocking sleep or poll: its turn interrupted, then told", async () => {
		const w = watched("FOREGROUND");
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.stops).toEqual([WORKER]);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("sleep やポーリング");
		// The verdict is DevHub's own classification: logged, not said.
		expect(w.told()[0]!.text).not.toContain("FOREGROUND");
		expect(w.run.logs.join("\n")).toContain("FOREGROUND");
	});

	it("says nothing to a member making progress, and asks nothing of an unchanged transcript", async () => {
		const w = watched("PROGRESS");
		w.run.service.observe();
		await w.look();
		expect(w.asked).toHaveLength(1);
		expect(w.told()).toEqual([]);
		await w.look();
		expect(w.asked).toHaveLength(1);
		w.change("[tool Bash] sleep 600 (foreground, running, 9min)");
		await w.look();
		expect(w.asked).toHaveLength(2);
		expect(w.asked[1]).toContain("sleep 600");
	});

	// Background work left behind an ended turn is the watch's alone. No `no_progress` meanwhile; the watch reaches it
	// one interval on, stops what runs (no turn to interrupt) and tells.
	it("an ended turn that left background work: no no_progress, judged at the watch's interval, told (no turn to interrupt, its work left running)", async () => {
		const w = watched("BACKGROUND", { status: "background" });
		const nagged = () =>
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			);
		w.run.service.observe();
		await settle();
		expect(nagged()).toEqual([]);
		expect(w.asked).toEqual([]);
		// Short of the interval: still nothing asked, nothing said.
		w.run.later(WAIT_CHECK_MS - 60_000);
		w.run.service.observe();
		await settle();
		expect(nagged()).toEqual([]);
		expect(w.asked).toEqual([]);
		w.run.later(60_000);
		w.run.service.observe();
		await settle();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([]);
		expect(w.told()).toHaveLength(1);
		expect(w.told()[0]!.text).toContain("番を終えたあと");
		expect(nagged()).toEqual([]);
	});

	it("an ended turn whose background work the judge finds progressing is left alone, and still not told no_progress", async () => {
		const w = watched("PROGRESS", { status: "background" });
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([]);
		expect(
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			),
		).toEqual([]);
		// Its background work over, it is idle with nothing running: the nag's.
		w.run.status(WORKER, "idle");
		await settle();
		expect(
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			),
		).toHaveLength(1);
	});

	it.each([
		["PROGRESS", false],
		["UNCLEAR", true],
	])(
		"an ended turn's background work, something new at each look, judged %s: before the person after half an hour: %s",
		async (verdict, said) => {
			const w = watched(verdict, { status: "background" });
			for (let look = 0; look < 6; look += 1) {
				w.change(`[assistant] ${String(look)}`);
				for (let at = 0; at < WAIT_CHECK_MS; at += SWEEP_INTERVAL_MS) {
					w.run.later(SWEEP_INTERVAL_MS);
					await settle();
				}
			}
			expect(w.asked.length).toBeGreaterThanOrEqual(5);
			expect(stalls(w.run)).toEqual(
				said ? [[w.task.id, "stood wait background"]] : [],
			);
		},
	);

	it("an ended turn whose background work a second look finds with nothing new is the nag's from then on", async () => {
		const w = watched("PROGRESS", { status: "background" });
		w.run.service.observe();
		const nagged = () =>
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			);
		await w.look();
		await settle();
		w.run.later(1_000);
		expect(w.asked).toHaveLength(1);
		expect(nagged()).toEqual([]);
		// Something new each look: judged again, still the watch's.
		w.change("[assistant] 9 割終わった");
		await w.look();
		await settle();
		w.run.later(1_000);
		expect(w.asked).toHaveLength(2);
		expect(nagged()).toEqual([]);
		// Nothing new: not judged again, and no wait of its own any more.
		await w.look();
		await settle();
		w.run.later(1_000);
		expect(w.asked).toHaveLength(2);
		expect(nagged()).toHaveLength(1);
	});

	it("a member idle until its loop comes again is not told no_progress; once no loop comes, it is", async () => {
		const w = watched("PROGRESS");
		const nagged = () =>
			w.run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("止まっています"),
			);
		const member = w.run.agents.find((one) => one.id === WORKER) as {
			loopAt?: number;
		};
		member.loopAt = w.run.clock.now + 600_000;
		w.run.status(WORKER, "idle");
		await settle();
		w.run.later(300_000);
		w.run.service.observe();
		await settle();
		expect(nagged()).toEqual([]);
		delete member.loopAt;
		w.run.service.observe();
		await settle();
		expect(nagged()).toHaveLength(1);
	});

	it("never judges an idle member with nothing running: that is the nag's", async () => {
		const w = watched("BACKGROUND", { status: "idle" });
		w.run.service.observe();
		await w.look();
		await w.look();
		await settle();
		expect(w.asked).toEqual([]);
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
	});

	it("judges a turn only once it has run a whole interval: a new turn starts the count again", async () => {
		const w = watched("FOREGROUND");
		w.run.service.observe();
		w.run.later(WAIT_CHECK_MS - 60_000);
		// The turn ends and another begins: its interval starts now.
		w.run.status(WORKER, "idle");
		w.run.status(WORKER, "working");
		w.run.later(120_000);
		await settle();
		expect(w.asked).toEqual([]);
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
	});

	it("an escalation of its task (a draft, while its member runs) does not exempt a waiting turn", async () => {
		const w = watched("FOREGROUND");
		w.run.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: w.task.id,
			title: "トークンが要る",
			markdown: BODY,
			agentId: WORKER,
		});
		w.run.service.observe();
		await w.look();
		await settle();
		expect(w.asked).toHaveLength(1);
		expect(w.stops).toEqual([WORKER]);
		expect(w.told()).toHaveLength(1);
	});

	it("leaves a turn waiting on the person alone: a permission prompt, or its CLI's question", async () => {
		for (const field of ["permission", "question"] as const) {
			const w = watched("FOREGROUND");
			const agent = w.run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
				question?: unknown;
			};
			agent[field] =
				field === "permission"
					? {
							request: "r1",
							what: "コマンド",
							choices: [
								{
									id: "allow",
									label: "Allow once",
									tone: "allow",
									takesText: false,
								},
							],
						}
					: {
							request: "q1",
							questions: [
								{
									id: "方式",
									header: "方式",
									text: "どちらで?",
									options: [],
									multiSelect: false,
									allowsOther: true,
								},
							],
						};
			w.run.service.observe();
			await w.look();
			await w.look();
			await settle();
			expect({ field, asked: w.asked }).toEqual({ field, asked: [] });
			expect(w.stops).toEqual([]);
		}
	});

	it("reads the turn again when the verdict comes back: one that ended meanwhile is not interrupted", async () => {
		let answer: (reply: string) => void = () => undefined;
		const w = watched(
			() =>
				new Promise<string>((resolve) => {
					answer = resolve;
				}),
		);
		w.run.service.observe();
		await w.look();
		expect(w.asked).toHaveLength(1);
		w.run.status(WORKER, "idle");
		answer("FOREGROUND");
		await settle();
		await settle();
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
		expect(
			w.run.service.waitChecks.verdictOf(w.run.store.task(w.task.id)!),
		).toBeUndefined();
	});

	it("a check that fails (its quick_text session failed) is made again at its time, the member going on; failing on, it is the task's report, with the session's words", async () => {
		const w = watched(() =>
			Promise.reject(
				new Refusal(
					"the quick_text session quick-1 failed: its session broke (refused): Reading additional input from stdin...",
					"短い問いが失敗しました。CLI の会話が止まりました（CLI: Reading additional input from stdin...）。",
				),
			),
		);
		w.run.service.observe();
		await w.look();
		await settle();
		expect(failures(w.run, w.task.id)).toEqual([["wait_check", 1]]);
		expect(w.run.service.troubles.all()).toEqual([]);
		await retries(w.run, 1, 2);
		expect(w.asked).toHaveLength(3);
		// Nobody interrupted, nothing told: the member works on.
		expect(w.stops).toEqual([]);
		expect(w.told()).toEqual([]);
		expect(w.run.service.states.all().get(w.task.id)?.kind).toBe("processing");
		const [trouble] = w.run.service.troubles.all().filter(troubleOpen);
		expect(trouble).toMatchObject({
			origin: "devhub",
			blocking: true,
			taskId: w.task.id,
		});
		expect(trouble!.title).toContain("長いターンの確認");
		expect(trouble!.markdown).toContain(
			"（CLI: Reading additional input from stdin...）",
		);
		expect(trouble!.markdown).not.toContain("quick-1");
		expect(trouble!.reason?.message).toContain(
			"the quick_text session quick-1",
		);
	});

	it("「再試行」 on a failing check's report runs it at once on the turn as it is — the same transcript included; the turn over, the report closes by itself", async () => {
		let fail = true;
		const w = watched(() =>
			fail
				? Promise.reject(new Error("the quick_text session quick-1 failed"))
				: Promise.resolve("FOREGROUND"),
		);
		w.run.service.observe();
		await w.look();
		await settle();
		await retries(w.run, 1, 2);
		expect(w.asked).toHaveLength(3);
		const [trouble] = w.run.service.troubles.all().filter(troubleOpen);
		fail = false;
		w.run.service.troubles.handleTrouble(trouble!.id, "retry");
		await settle();
		await settle();
		expect(w.asked).toHaveLength(4);
		expect(w.stops).toEqual([WORKER]);
		expect(failures(w.run, w.task.id)).toEqual([]);
		// The turn over: nothing is left to look at.
		const over = watched(() =>
			Promise.reject(new Error("the quick_text session quick-2 failed")),
		);
		over.run.service.observe();
		await over.look();
		await settle();
		await retries(over.run, 1, 2);
		const [failed] = over.run.service.troubles.all().filter(troubleOpen);
		over.run.status(WORKER, "idle");
		expect(failures(over.run, over.task.id)).toEqual([]);
		expect(over.run.service.troubles.trouble(failed!.id)?.handled?.how).toBe(
			"over",
		);
		over.run.later(60 * 60_000);
		await settle();
		expect(over.asked).toHaveLength(3);
	});

	it("looks at nobody while the mode is off", async () => {
		const w = watched("BACKGROUND", { mode: "off" });
		w.run.service.observe();
		await w.look();
		expect(w.asked).toEqual([]);
		expect(w.told()).toEqual([]);
	});
});
