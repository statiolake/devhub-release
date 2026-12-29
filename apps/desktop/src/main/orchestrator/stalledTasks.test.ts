import { nextMoment } from "../../model/waiting.testKit.js";
import { aSuppressedEvent } from "../../model/escalationKinds.testKit.js";
import type { AgentId } from "../../model/ids.js";
import { knownItem } from "../../model/github.testKit.js";
import { escalationId, type TaskId } from "../../model/orchestrationIds.js";
import { taskStateWords } from "../../model/taskState.js";
import { describe, expect, it } from "vitest";
import { escalationState, isDraft } from "../../model/escalations.js";
import { SWEEP_INTERVAL_MS } from "../../model/passTimes.js";
import { SCREENING_STALLED_NOTE } from "./stalledTasks.js";
import { troubleButtons, troubleOpen } from "../../model/troubles.js";
import {
	readBack,
	ORCH,
	WORKER,
	ISSUE_URL,
	stalls,
	causes,
	failures,
	retries,
	world,
	issue,
	BODY,
	H,
	MIN,
} from "./orchestratorWorld.testKit.js";
import { limitReached } from "../shell/githubHttp.js";

describe("放置 is never a resting state (docs/orchestrator.md, 「放置 is said with what acts next」)", () => {
	type Run = ReturnType<typeof world>;
	/** `minutes` of sweeps; at each, no task is 放置 with nothing acting on it and no report open. */
	const sweeps = async (run: Run, minutes: number) => {
		for (let at = 0; at < minutes * MIN; at += SWEEP_INTERVAL_MS) {
			run.later(SWEEP_INTERVAL_MS);
			await nextMoment();
			for (const [id, state] of run.service.states.all())
				if (state.kind === "neglected")
					expect(
						state.overdue,
						`%${String(id)} 放置 with nothing acting on it`,
					).toBeUndefined();
		}
	};
	const next = (run: Run, id: TaskId) => {
		const state = run.service.states.all().get(id);
		return state?.kind === "neglected" ? state.on : state?.kind;
	};
	/** The act task `id` waits on to be tried again (待機). */
	const again = (run: Run, id: TaskId) => {
		const state = run.service.states.all().get(id);
		return state?.kind === "waiting" && state.on.kind === "retry"
			? state.on.failed.act
			: undefined;
	};
	const report = (run: Run) => {
		const open = run.service.troubles
			.all()
			.filter((one) => troubleOpen(one) && one.condition !== undefined);
		expect(open).toHaveLength(1);
		return open[0]!;
	};
	const asks = (run: Run, id: TaskId) =>
		run.sent.filter((one) => one.startsWith(`[task.notice] %${String(id)}`));
	const nags = (run: Run) =>
		run.to.filter(
			(one) =>
				one.agent === WORKER && one.text.includes("作業が止まっています"),
		);
	/** The leader's agent taken off the roster; given back by what it returns. */
	const leaderGone = (run: Run) => {
		const at = run.agents.findIndex((one) => one.id === ORCH);
		const [leader] = run.agents.splice(at, 1);
		return () => {
			run.agents.splice(at, 0, leader!);
		};
	};
	/** A task with a card, whose re-read before telling answers as `read` does. */
	const reading = (read: () => Promise<unknown>) => {
		let reads = 0;
		const run = world({
			items: [issue()],
			readCard: () => {
				reads += 1;
				return read();
			},
		});
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		return { run, task, reads: () => reads };
	};

	it("a re-read before telling that failed once is made again by the next sweep, and the event told", async () => {
		let works = false;
		const { run, task, reads } = reading(() =>
			works ? Promise.resolve() : Promise.reject(new Error("502")),
		);
		run.later(1_000);
		await nextMoment();
		expect(reads()).toBe(1);
		expect(asks(run, task.id)).toEqual([]);
		expect(again(run, task.id)).toBe("read");
		works = true;
		await sweeps(run, 1);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(stalls(run)).toEqual([]);
	});

	it("one that keeps failing goes to the person with GitHub's words, is tried on under the report, and the report closes once it is told", async () => {
		let works = false;
		const { run, task, reads } = reading(() =>
			works ? Promise.resolve() : Promise.reject(new Error("502 Bad Gateway")),
		);
		await sweeps(run, 1);
		expect(stalls(run)).toEqual([]);
		await sweeps(run, 2);
		expect(stalls(run)).toEqual([]);
		expect(causes(run)).toEqual([["github", [task.id]]]);
		const raised = report(run);
		expect(raised).toMatchObject({ blocking: true, origin: "devhub" });
		expect(raised.markdown).toContain("GitHub から読めない: ");
		expect(raised.reason?.message).toContain("502 Bad Gateway");
		expect(run.service.states.all().get(task.id)?.kind).toBe("answer");
		const before = reads();
		await sweeps(run, 5);
		expect(reads()).toBeGreaterThan(before);
		expect(report(run).id).toBe(raised.id);
		works = true;
		await sweeps(run, 10);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(causes(run)).toEqual([]);
		expect(run.service.troubles.trouble(raised.id)?.handled?.how).toBe("over");
	});

	it("GitHub's rate limit is waited out, an hour at most", async () => {
		const { run, task } = reading(() =>
			Promise.reject(limitReached("GitHub rate limit: 0/5000", undefined)),
		);
		await sweeps(run, 60);
		expect(next(run, task.id)).toEqual({ kind: "rate_limit" });
		expect(causes(run)).toEqual([]);
		await sweeps(run, 15);
		expect(causes(run)).toEqual([["github", [task.id]]]);
	});

	it("hours the machine slept are no hours a step stood", async () => {
		const run = world();
		leaderGone(run);
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.later(1_000);
		await nextMoment();
		run.slept(8 * H);
		await nextMoment();
		expect(next(run, task.id)).toEqual({ kind: "no_leader" });
		expect(causes(run)).toEqual([]);
	});

	it("no leader to tell: said within two minutes, and over once one is there", async () => {
		const run = world();
		const back = leaderGone(run);
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		run.later(1_000);
		expect(next(run, task.id)).toEqual({ kind: "no_leader" });
		await sweeps(run, 2);
		expect(causes(run)).toEqual([["no_leader", [task.id]]]);
		expect(report(run).markdown).toContain("Orchestrator を起動");
		back();
		await sweeps(run, 1);
		expect(asks(run, task.id)).toHaveLength(1);
		expect(causes(run)).toEqual([]);
	});

	it("a send to the member that fails each time is one report, with why, and over once it is taken", async () => {
		let takes = false;
		const run = world({
			taken: (agent) =>
				agent === WORKER && !takes
					? Promise.reject(new Error("入力欄に書けない"))
					: undefined,
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		await sweeps(run, 12);
		expect(stalls(run)).toEqual([[task.id, "failed send"]]);
		expect(report(run).reason?.message).toBe("入力欄に書けない");
		takes = true;
		// Its next try, ten minutes after the last at most.
		await sweeps(run, 10);
		expect(failures(run, task.id)).toEqual([]);
		expect(stalls(run)).toEqual([]);
		run.status(WORKER, "working");
		expect(stalls(run)).toEqual([]);
	});

	it("the report on a leader turn that keeps failing outlives a restart, which tells the event again at once; both its buttons do too", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		await sweeps(run, 12);
		expect(failures(run, task.id)).toEqual([["leader_turn", 1]]);
		expect(stalls(run)).toEqual([]);
		await sweeps(run, 12);
		expect(stalls(run)).toEqual([[task.id, "failed leader_turn"]]);
		for (const how of ["retry", "close"] as const) {
			const started = world({
				store: readBack(run),
				start: run.clock.now() + 1_000,
			});
			// Its first pass, in `world`, may tell it already: `to`, not `sent`.
			const told = () =>
				started.to.filter((one) =>
					one.text.startsWith(`[task.notice] %${String(task.id)}`),
				);
			started.later(1_000);
			expect(stalls(started)).toEqual([[task.id, "failed leader_turn"]]);
			expect(told(), how).toHaveLength(1);
			started.service.troubles.handleTrouble(report(started).id, how);
			started.later(1_000);
			await nextMoment();
			expect(told(), how).toHaveLength(1);
			expect(stalls(started), how).toEqual([]);
		}
	});

	it("a cleanup that keeps failing: 「閉じる」 is as if it had never failed, so it is tried at once and reported again after its failures; 「再試行」 runs it, and the task goes", async () => {
		let fails = true;
		let ran = 0;
		const said = new Set<string>();
		const run = world({
			ports: {
				publish: (board) => {
					for (const one of board.tasks) said.add(one.state.kind);
				},
			},
			finishTaskWork: () => {
				ran += 1;
				return fails
					? Promise.reject(new Error("worktree を消せない: Permission denied"))
					: Promise.resolve(["worktree を削除した"]);
			},
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		said.clear();
		await expect(run.service.endings.dropTask(task.id)).rejects.toThrow();
		await retries(run, 1, 2);
		expect(stalls(run)).toEqual([[task.id, "failed cleanup"]]);
		const first = report(run);
		expect(first.markdown).toContain("権限がありません");
		run.service.troubles.handleTrouble(first.id, "close");
		await nextMoment();
		await nextMoment();
		expect(ran).toBe(4);
		expect(failures(run, task.id)).toEqual([["cleanup", 1]]);
		expect(stalls(run)).toEqual([]);
		await retries(run, 1, 2);
		expect(stalls(run)).toEqual([[task.id, "failed cleanup"]]);
		expect(report(run).id).not.toBe(first.id);
		fails = false;
		run.service.troubles.handleTrouble(report(run).id, "retry");
		await nextMoment();
		await nextMoment();
		expect(run.store.task(task.id)).toBeUndefined();
		expect(stalls(run)).toEqual([]);
		expect(run.notices.size).toBe(0);
		// Its end decided, it was never left for anyone to take up.
		expect([...said].sort()).toEqual(["answer", "waiting"]);
	});

	it("a cleanup that runs on for ten minutes without an end is before the person too", async () => {
		const run = world({
			finishTaskWork: () => new Promise(() => undefined),
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		void run.service.endings.dropTask(task.id);
		await nextMoment();
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "closing" },
		});
		await sweeps(run, 12);
		expect(stalls(run)).toEqual([[task.id, "stood wait closing"]]);
	});

	it("a report someone revised keeps their words while the act fails on", async () => {
		const run = world({
			finishTaskWork: () => Promise.reject(new Error("Permission denied")),
		});
		const task = run.service.tasks.newTask({ title: "調査" });
		await expect(run.service.endings.dropTask(task.id)).rejects.toThrow();
		await retries(run, 1, 2);
		const raised = report(run);
		run.service.troubles.reviseTrouble(
			raised.id,
			{ title: "権限が足りない" },
			"人",
		);
		await retries(run, 3, 2);
		run.later(1_000);
		expect(report(run)).toMatchObject({
			id: raised.id,
			title: "権限が足りない",
		});
	});

	it("the person's words are sent at once, however far off the next try of a send that failed", async () => {
		let takes = false;
		const run = world({
			taken: (agent) =>
				agent === WORKER && !takes
					? Promise.reject(new Error("入力欄に書けない"))
					: undefined,
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		await sweeps(run, 12);
		takes = true;
		run.service.memberWords.instruct(task.id, "先に README を直して");
		await nextMoment();
		expect(
			run.to.some(
				(one) =>
					one.agent === WORKER && one.text.includes("先に README を直して"),
			),
		).toBe(true);
		expect(failures(run, task.id)).toEqual([]);
	});

	/** WORKER's question raised in its turn, the turn over. */
	const asked = (run: Run, by: AgentId) => {
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		const one = run.raiseDraft({
			origin: by === ORCH ? "leader" : "member",
			kind: "question",
			taskId: task.id,
			title: "今夜移行するか",
			markdown: BODY,
			agentId: WORKER,
			raisedBy: by,
		});
		run.status(WORKER, "idle");
		return { task, id: one.id };
	};

	it("a draft whose raiser never stops is shown by DevHub: it is the report, none beside it", async () => {
		const run = world({ drafts: true });
		run.status(ORCH, "working");
		const { task, id } = asked(run, ORCH);
		await sweeps(run, 5);
		expect(isDraft(run.service.escalations.byId(id)!)).toBe(true);
		expect(next(run, task.id)).toEqual({ kind: "draft" });
		await sweeps(run, 7);
		expect(isDraft(run.service.escalations.byId(id)!)).toBe(false);
		expect(run.service.troubles.all()).toEqual([]);
		expect(run.service.states.all().get(task.id)?.kind).toBe("answer");
	});

	it("a screening with no leader to judge it goes to the person as it is, saying so", async () => {
		const run = world({ drafts: true });
		leaderGone(run);
		const { id } = asked(run, WORKER);
		expect(escalationState(run.service.escalations.byId(id)!)).toBe(
			"screening",
		);
		await sweeps(run, 2);
		const shown = run.service.escalations.byId(id)!;
		expect(escalationState(shown)).toBe("open");
		expect(shown.screening?.released?.reason).toBe(SCREENING_STALLED_NOTE);
		expect(run.service.troubles.all()).toEqual([]);
	});

	it("a pinned task's escalation is read by the screener in off too; another's waits, 待機", async () => {
		for (const pinned of [true, false]) {
			const prompts: string[] = [];
			const run = world({
				drafts: true,
				mode: "off",
				screener: (prompt) => {
					prompts.push(prompt);
					return Promise.resolve("master\n取り消せない\n要約:\n移行するか");
				},
			});
			const task = run.service.tasks.newTask({ title: "移行" });
			// Pinned once it has its member: no leader turn asks for one.
			run.service.tasks.bindTask(task.id, WORKER);
			run.service.tasks.setPinned(task.id, pinned);
			run.status(WORKER, "working");
			run.raiseDraft({
				origin: "member",
				kind: "question",
				taskId: task.id,
				title: "今夜移行するか",
				markdown: BODY,
				agentId: WORKER,
			});
			run.status(WORKER, "idle");
			await sweeps(run, 1);
			expect(prompts.length > 0, String(pinned)).toBe(pinned);
			expect(run.service.states.all().get(task.id)?.kind).toBe(
				pinned ? "answer" : "waiting",
			);
		}
	});

	it("an event the person muted is their word: 待機, nothing told, nothing reported", async () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.later(SWEEP_INTERVAL_MS);
		await nextMoment();
		// Told once, and muted then: what stands is what can be muted.
		expect(nags(run)).toHaveLength(1);
		run.store.mute(
			task.id,
			aSuppressedEvent({ by: { kind: "escalation", id: escalationId(1) } }),
		);
		await sweeps(run, 30);
		await nextMoment();
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "muted" },
		});
		expect(nags(run)).toHaveLength(1);
		expect(stalls(run)).toEqual([]);
	});

	it("off, nothing new is reported, and a cause that was is no less there: only a try would show it gone", async () => {
		const run = world();
		leaderGone(run);
		const task = run.service.tasks.newTask({ title: "誰もいない" });
		await sweeps(run, 2);
		expect(causes(run)).toEqual([["no_leader", [task.id]]]);
		run.service.modes.setMode("off");
		const later = run.service.tasks.newTask({ title: "あとから" });
		await sweeps(run, 15);
		expect(causes(run)).toEqual([["no_leader", [task.id]]]);
		expect(run.service.states.all().get(later.id)?.kind).toBe("waiting");
	});
});

describe("one cause, one report (docs/orchestrator.md, 「One cause, one report」)", () => {
	type Run = ReturnType<typeof world>;
	const sweeps = async (run: Run, minutes: number) => {
		for (let at = 0; at < minutes * MIN; at += SWEEP_INTERVAL_MS) {
			run.later(SWEEP_INTERVAL_MS);
			await nextMoment();
		}
	};
	const kinds = (run: Run, ids: readonly TaskId[]) =>
		ids.map((id) => run.service.states.all().get(id)?.kind);
	/** No leader on the roster, `titles` as tasks; what alerted, by report. */
	const leaderless = (...titles: string[]) => {
		const alerts: number[] = [];
		const run = world({
			ports: { troubleRaised: (report) => alerts.push(report.id) },
		});
		const at = run.agents.findIndex((one) => one.id === ORCH);
		const [leader] = run.agents.splice(at, 1);
		const ids = titles.map((title) => run.service.tasks.newTask({ title }).id);
		return {
			run,
			alerts,
			ids,
			leaderBack: () => {
				run.agents.splice(at, 0, leader!);
			},
		};
	};

	it("stands on every task it stops, each 回答待ち through it, rings once, and closes by itself when the cause is gone", async () => {
		const { run, alerts, ids, leaderBack } = leaderless("A", "B", "C");
		await sweeps(run, 3);
		expect(causes(run)).toEqual([["no_leader", ids]]);
		expect(stalls(run)).toEqual([]);
		expect(kinds(run, ids)).toEqual(["answer", "answer", "answer"]);
		const [raised] = run.service.troubles.all();
		for (const id of ids) {
			const wire = run.service.board.taskWire(run.store.task(id)!);
			expect(wire.troubles?.map((one) => [one.id, one.tasks])).toEqual([
				[raised!.id, ids],
			]);
			expect(raised!.markdown).toContain(`- %${String(id)}「`);
		}
		await sweeps(run, 60);
		expect(alerts).toEqual([raised!.id]);
		expect(run.service.troubles.all()).toHaveLength(1);
		leaderBack();
		await sweeps(run, 1);
		expect(causes(run)).toEqual([]);
		expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe("over");
	});

	it("takes a task it comes to stop, and lets go of one that ends, without ringing again", async () => {
		const { run, alerts, ids } = leaderless("A", "B");
		await sweeps(run, 3);
		const later = run.service.tasks.newTask({ title: "C" }).id;
		await sweeps(run, 3);
		expect(causes(run)).toEqual([["no_leader", [...ids, later]]]);
		expect(run.service.troubles.all()[0]!.markdown).toContain("「C」");
		await run.service.endings.dropTask(ids[0]!);
		run.later(1_000);
		expect(causes(run)).toEqual([["no_leader", [ids[1], later]]]);
		expect(run.service.troubles.all()[0]).toMatchObject({ taskId: ids[1] });
		expect(run.service.troubles.all()[0]!.markdown).not.toContain("「A」");
		expect(alerts).toHaveLength(1);
	});

	it("goes with the last task it stops", async () => {
		const { run, ids } = leaderless("A");
		await sweeps(run, 3);
		const [raised] = run.service.troubles.all();
		await run.service.endings.dropTask(ids[0]!);
		run.later(1_000);
		expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe("over");
	});

	it("「再試行」 on it tries for all of them at once", async () => {
		const reads: string[] = [];
		let works = false;
		const urls = [7, 8].map(
			(number) => `https://github.com/acme/app/issues/${String(number)}`,
		);
		const run = world({
			items: urls.map((url) => knownItem(url, { assignedToMe: true })),
			readCard: (url) => {
				reads.push(url);
				return works ? Promise.resolve() : Promise.reject(new Error("502"));
			},
		});
		const ids = urls.map(
			(url) => run.service.tasks.newTask({ title: url, issue: url }).id,
		);
		await sweeps(run, 4);
		expect(causes(run)).toEqual([["github", ids]]);
		reads.length = 0;
		works = true;
		run.service.troubles.handleTrouble(
			run.service.troubles.all()[0]!.id,
			"retry",
		);
		await nextMoment();
		await nextMoment();
		expect([...new Set(reads)].sort()).toEqual(urls);
		await sweeps(run, 1);
		expect(causes(run)).toEqual([]);
		for (const id of ids)
			expect(
				run.sent.filter((one) =>
					one.startsWith(`[task.notice] %${String(id)}`),
				),
			).toHaveLength(1);
	});

	it("a restart closes nothing and rings nothing: off as at every launch, and once on again", async () => {
		const first = leaderless("A", "B");
		await sweeps(first.run, 3);
		const [raised] = first.run.service.troubles.all();
		const alerts: number[] = [];
		const run = world({
			store: readBack(first.run),
			start: first.run.clock.now(),
			mode: "off",
			leaderUnlisted: true,
			ports: { troubleRaised: (report) => alerts.push(report.id) },
		});
		await sweeps(run, 10);
		expect(causes(run)).toEqual([["no_leader", first.ids]]);
		run.service.modes.setMode("full");
		await sweeps(run, 10);
		expect(causes(run)).toEqual([["no_leader", first.ids]]);
		expect(run.service.troubles.all().map((one) => one.id)).toEqual([
			raised!.id,
		]);
		expect(alerts).toEqual([]);
		run.agents.push({ ...run.agents[0]!, id: ORCH, name: "orchestrator" });
		await sweeps(run, 1);
		expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe("over");
	});

	it("「知らせを止める」 on it: neither counted nor said until the cause has gone and come back; its tasks go on saying it, with 「再試行」", async () => {
		const { run, alerts, ids, leaderBack } = leaderless("A", "B");
		await sweeps(run, 3);
		const [raised] = run.service.troubles.all();
		run.service.troubles.handleTrouble(raised!.id, "seen");
		await sweeps(run, 60);
		expect(causes(run)).toEqual([["no_leader", ids]]);
		expect(run.service.troubles.trouble(raised!.id)?.handled).toBeUndefined();
		expect(kinds(run, ids)).toEqual(["waiting", "waiting"]);
		for (const id of ids) {
			const wire = run.service.board.taskWire(run.store.task(id)!);
			expect(taskStateWords(wire.state)).toBe("待機 (リーダーが動いていない)");
			expect(wire.troubles?.map((one) => troubleButtons(one))).toEqual([
				["retry"],
			]);
		}
		expect(alerts).toEqual([raised!.id]);
		expect(() =>
			run.service.troubles.handleTrouble(raised!.id, "seen"),
		).toThrow();
		expect(() =>
			run.service.troubles.handleTrouble(raised!.id, "close"),
		).toThrow();
		// Tried again and still so: nothing is said anew.
		run.service.troubles.handleTrouble(raised!.id, "retry");
		await sweeps(run, 3);
		expect(run.service.troubles.all().map((one) => one.id)).toEqual([
			raised!.id,
		]);
		// Gone, and come back: said again.
		leaderBack();
		await sweeps(run, 1);
		expect(run.service.troubles.trouble(raised!.id)?.handled?.how).toBe("over");
		run.agents.splice(
			run.agents.findIndex((one) => one.id === ORCH),
			1,
		);
		run.service.tasks.newTask({ title: "C" });
		await sweeps(run, 5);
		expect(causes(run).map(([cause]) => cause)).toEqual(["no_leader"]);
		expect(alerts.length).toBeGreaterThan(1);
	});

	it("is not on a task that is at work, nor over for it: the cause was not shown gone", async () => {
		const { run, ids } = leaderless("A");
		await sweeps(run, 3);
		const [raised] = run.service.troubles.all();
		run.service.tasks.bindTask(ids[0]!, WORKER);
		run.status(WORKER, "working");
		await sweeps(run, 3);
		expect(causes(run)).toEqual([["no_leader", []]]);
		expect(kinds(run, ids)).toEqual(["processing"]);
		expect(
			run.service.board.taskWire(run.store.task(ids[0]!)!).troubles,
		).toBeUndefined();
		run.status(WORKER, "idle");
		await sweeps(run, 60);
		expect(
			run.service.troubles
				.all()
				.filter((one) => one.condition?.kind === "shared_cause")
				.map((one) => [one.id, one.handled]),
		).toEqual([[raised!.id, undefined]]);
	});

	it("is not one task's to move to another", async () => {
		const { run } = leaderless("A", "B");
		await sweeps(run, 3);
		expect(() =>
			run.service.troubles.separateTrouble(run.service.troubles.all()[0]!.id, {
				by: "leader",
			}),
		).toThrow("同じ原因で止まっている");
	});

	it("leaves a task that something else holds alone", async () => {
		const { run, ids } = leaderless("A", "B");
		run.service.tasks.bindTask(ids[1]!, WORKER);
		run.status(WORKER, "working");
		await sweeps(run, 3);
		expect(causes(run)).toEqual([["no_leader", [ids[0]]]]);
		expect(kinds(run, ids)).toEqual(["answer", "processing"]);
	});
});
