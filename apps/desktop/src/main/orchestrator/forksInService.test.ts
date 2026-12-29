import { HandClock } from "../../model/clock.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { bothRead } from "../../model/refusal.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { AgentId } from "../../model/ids.js";
import type { AgentSaid } from "../../model/agents.testKit.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import { serviceWith } from "./servicePorts.testKit.js";
import type { Escalations } from "./escalations.js";
import { answerAbout, answeredNext } from "./eventWords.js";
import { INJECTED_TEXTS } from "../../model/injectedTexts.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";
import type { OrchestratorEvent } from "./events.js";
import { FORK_CAP } from "../../model/orchestratorModes.js";
import { NoRouterSession, PurposesExhausted } from "./forks.js";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import { OrchestratorService } from "./orchestratorService.js";
import type { OwnFailure } from "./ownFailures.js";
import { isDraft, type Escalation } from "../../model/escalations.js";
import { troubleOpen } from "../../model/troubles.js";
import { ORCH, tick } from "./forks.testKit.js";
import { withoutMemory } from "./orchestratorWorld.testKit.js";

/**
 * An escalation raised and shown: a draft first, shown at the next pass
 * (no raiser named: none to wait for; the task's member not running).
 */
function raiseShown(
	service: OrchestratorService,
	request: Parameters<Escalations["raise"]>[0],
): Escalation {
	const drafted = service.escalations.raise(request);
	service.observe();
	const shown = service.escalations.byId(drafted.id);
	if (shown === undefined || isDraft(shown))
		throw new Error(`!${String(drafted.id)} is still a draft`);
	return shown;
}

/** The heading over the master's words in the main leader's copy of an answer, as a pattern. */
const LEADER_WORDS_HEAD = INJECTED_TEXTS.answered_words.text.replace(
	/[.*+?^${}()|[\]\\]/gu,
	"\\$&",
);
const WORKER = anAgentId("a1b2c3d4-0000-4000-8000-000000000000");

describe("the service with forks", () => {
	function world(
		options: {
			forkDeliveries?: boolean;
			/** A launch: off, the router restored with no session yet. */
			launch?: boolean;
			/** The invariant held over the task agents (`task.idle`). */
			invariant?: boolean;
			/** Every fork fails to launch. */
			startFails?: boolean;
			/** No profile can run a fork while this says so (`PurposesExhausted`). */
			exhausted?: () => boolean;
			/** The ports' `transcript`. */
			transcript?: (agentId: AgentId) => Promise<string | undefined>;
			/** The mode it starts in; absent: full (off for a launch). */
			mode?: "full" | "saving" | "off";
		} = {},
	) {
		const router = { session: options.launch !== true };
		const to: [string, string][] = [];
		const clock = new HandClock(1_000_000);
		const sent: string[] = [];
		const started: { label: string; text: string }[] = [];
		/** DevHub's own failures on the アプリ内通知, by key. */
		const notices = new Map<string, OwnFailure>();
		const agents: AgentSaid[] = [
			{
				id: ORCH,
				name: "orchestrator",
				workspaceId: aWorkspaceId("w"),
				status: "idle",
				close: "idle",
				presentation: "gui",
			},
		];
		const store = TaskStore.inMemory();
		const service = serviceWith(clock, {
			store,
			report: (key, failure) => {
				notices.set(key, failure);
			},
			resolve: (key) => {
				notices.delete(key);
			},
			agents: () => agents,
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "{EVENT}",
				fork_deliveries: options.forkDeliveries ?? true,
			}),
			deliver: (agent, text) => {
				sent.push(text);
				to.push([agent, text]);
				return { kind: "written", written: 0 };
			},
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					if (options.startFails === true)
						return Promise.reject(new Error("claude: spawn failed"));
					if (options.exhausted?.() === true)
						return Promise.reject(
							new PurposesExhausted(
								"no profile can run a leader",
								clock.now() + 3_600_000,
								[
									{
										profile: "claude-max",
										unusable: {
											provider: "anthropic",
											reason: bothRead("上限に達した"),
											until: clock.now() + 3_600_000,
										},
									},
								],
							),
						);
					if (!router.session)
						return Promise.reject(
							new NoRouterSession("the orchestrator has no session yet"),
						);
					started.push(request);
					// Its first message queued, as DevHub's start leaves it.
					agents.push({
						id: anAgentId(`fork-${String(started.length)}`),
						name: request.label,
						workspaceId: aWorkspaceId("w"),
						status: "idle",
						close: "idle",
						presentation: "gui",
						sending: true,
					});
					return Promise.resolve(anAgentId(`fork-${String(started.length)}`));
				},
				finished: () =>
					Promise.resolve({ over: true, text: "task の担当に渡した" }),
				close: () => undefined,
			},
			mode: options.mode ?? (options.launch === true ? "off" : "full"),
			...(options.transcript === undefined
				? {}
				: { transcript: options.transcript }),
			...(options.invariant === true
				? { invariant: () => ({ items: [] }) }
				: {}),
		});
		/** Fork `id` takes a turn: working, then idle. */
		const turn = async (id: string) => {
			const at = agents.findIndex((one) => one.id === id);
			agents[at] = { ...agents[at]!, status: "working" };
			service.observe();
			agents[at] = { ...agents[at]!, status: "idle" };
			service.observe();
			await tick();
		};
		return {
			service,
			store,
			sent,
			started,
			agents,
			router,
			clock,
			to,
			turn,
			notices,
		};
	}

	const BODY =
		"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない";

	it("a clean restart: the handler at work waits for the new orchestrator, init goes to it, the plan is untouched", async () => {
		const run = world();
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answers.give(one.id, "承認する");
		await tick();
		expect(run.started).toHaveLength(1);
		const plan = JSON.stringify(run.store.tasks());
		// Stopped: the handler's delivery waits, the queue kept through release.
		expect(run.service.leaderTurns.requeueLeaderTurns()).toBe(1);
		run.service.leaderTurns.carryAcrossRestart();
		run.agents.splice(
			run.agents.findIndex((agent) => agent.id === ORCH),
			1,
		);
		run.service.leaderTurns.release();
		run.to.length = 0;
		const fresh = anAgentId("orch-new");
		run.agents.push({
			id: fresh,
			name: "orchestrator",
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		run.service.leaderTurns.assign(fresh);
		run.service.observe();
		await tick();
		expect(
			run.to.some(
				([agent, text]) => agent === fresh && text.includes("[devhub.init]"),
			),
		).toBe(true);
		expect(run.to.every(([agent]) => agent === fresh)).toBe(true);
		// One init: the start's own, a turn of the pool.
		expect(
			run.to.filter(([, text]) => text.includes("[devhub.init]")),
		).toHaveLength(1);
		// The answer is handled again, once, as a fork of the new one.
		expect(run.started).toHaveLength(2);
		expect((run.started[1] as { orchestratorId?: string }).orchestratorId).toBe(
			fresh,
		);
		expect(run.started[1]!.label).toBe(`!${String(one.id)} の対応`);
		expect(JSON.stringify(run.store.tasks())).toBe(plan);
		// Closed, kept answered: the delivery carries the answer.
		expect(
			escalationsShown(run.service).find((esc) => esc.id === one.id)?.state,
		).toBe("answered");
	});

	it("says no usable profile for what is about no task as DevHub's own failure on the アプリ内通知: no escalation, it stands past its hour, 「再試行」 tries now, and it is taken down once nothing holds", async () => {
		let exhausted = true;
		const run = world({ exhausted: () => exhausted });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		const notice = () => run.notices.get("orchestrator:no_profile");
		run.service.events.dispatch({ type: "custom.check", text: "x" });
		await tick();
		await tick();
		run.service.observe();
		expect(notice()?.summary).toContain("使えるプロファイルがありません");
		expect(notice()?.detail).toContain("claude-max（anthropic）: 上限に達した");
		expect(notice()?.retry).toBeDefined();
		// Not an escalation, nor a report: it stops no task.
		expect(
			escalationsShown(run.service).filter((one) => one.origin === "devhub"),
		).toEqual([]);
		expect(run.service.troubles.all()).toEqual([]);
		// Level: the same one while the pool is held, past any hour.
		run.clock.jump(2 * 3_600_000);
		run.service.observe();
		expect([...run.notices.keys()]).toEqual(["orchestrator:no_profile"]);
		// 「再試行」 while still exhausted: tried now, held again, said again.
		notice()!.retry!();
		await tick();
		await tick();
		run.service.observe();
		expect(notice()?.detail).toContain("claude-max（anthropic）: 上限に達した");
		// A profile usable again: 「再試行」 starts it, and the notice goes.
		exhausted = false;
		notice()!.retry!();
		await tick();
		await tick();
		run.service.observe();
		expect(notice()).toBeUndefined();
	});

	it("no usable profile for what tasks wait on is the one report of that cause on them, no notice beside it; 「再試行」 starts them all, and it is over once they run", async () => {
		let exhausted = true;
		const run = world({ exhausted: () => exhausted });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		const ids = ["移行", "調査"].map(
			(title) => run.service.tasks.newTask({ title }).id,
		);
		const settled = async () => {
			for (let pass = 0; pass < 3; pass += 1) {
				run.service.observe();
				await tick();
			}
		};
		await settled();
		const open = () => run.service.troubles.all().filter(troubleOpen);
		expect(open().map((one) => [one.condition?.marks, one.tasks])).toEqual([
			["no_profile", ids],
		]);
		expect(open()[0]!.markdown).toContain(
			"claude-max（anthropic）: 上限に達した",
		);
		for (const id of ids)
			expect(run.service.states.all().get(id)?.kind).toBe("answer");
		expect(run.notices.has("orchestrator:no_profile")).toBe(false);
		// Still none: tried now, and the same report stands.
		const first = open()[0]!;
		run.service.troubles.handleTrouble(first.id, "retry");
		await settled();
		expect(open().map((one) => [one.id, one.tasks])).toEqual([[first.id, ids]]);
		exhausted = false;
		run.service.troubles.handleTrouble(open()[0]!.id, "retry");
		await settled();
		expect(open()).toEqual([]);
		for (const id of ids)
			expect(run.service.states.all().get(id)?.kind).toBe("checking");
	});

	it("says a handler with no task that could not start as DevHub's own failure on the アプリ内通知, once while it stands, never an escalation", async () => {
		const run = world({ startFails: true });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		for (let again = 0; again < 3; again += 1) {
			run.service.events.dispatch({ type: "custom.check", text: "x" });
			await tick();
			await tick();
		}
		const keys = [...run.notices.keys()];
		expect(keys).toEqual([
			expect.stringMatching(/^orchestrator:step:handler_start_failed:/u),
		]);
		expect(run.notices.get(keys[0]!)?.summary).toContain(
			"起動できませんでした",
		);
		expect(run.notices.get(keys[0]!)?.retry).toBeDefined();
		expect(
			escalationsShown(run.service).filter((one) => one.origin === "devhub"),
		).toEqual([]);
		expect(run.store.tasks().filter((one) => one.tracking === true)).toEqual(
			[],
		);
	});

	it("keeps a handler that could not start, about its task, on the task, and says it nowhere else; the task's escalations are untouched", async () => {
		const run = world({ startFails: true });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answers.give(one.id, "承認する");
		await tick();
		await tick();
		const failed = () => run.store.task(task.id)?.failedActs ?? [];
		expect(failed()).toMatchObject([{ act: "leader_turn", tries: 1 }]);
		expect(failed()[0]!.reason.message).toContain("claude: spawn failed");
		expect([...run.notices.keys()]).toEqual([]);
		// Nothing raised on the task: its answered !1 is kept, closed.
		expect(
			run.service.board
				.taskWire(run.store.task(task.id)!)
				.escalations.filter((esc) => esc.state === "open"),
		).toEqual([]);
		// The person's words on the task fail the same way: the one act again.
		run.service.events.dispatch({
			type: "person.new_request",
			task: { id: task.id, title: "移行" },
			text: "もう一度",
		} as OrchestratorEvent);
		await tick();
		await tick();
		expect(failed().map((one) => one.act)).toEqual(["leader_turn"]);
		expect(
			[...run.notices.keys()].filter((one) =>
				one.endsWith(`:%${String(task.id)}`),
			),
		).toEqual([]);
	});

	it("sends init to the orchestrator, and forks an answer instead of sending it", async () => {
		const run = world();
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		expect(run.sent.join("\n")).toContain("[devhub.init]");
		run.sent.length = 0;
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await run.service.answers.give(one.id, "承認する");
		await tick();
		// The router is told the answer as a record, in one message: the
		// escalation's summary (no screener here: its own title and body,
		// said so), then the master's words as written.
		expect(run.sent).toEqual([
			expect.stringContaining(
				`!${String(one.id)} (%${String(task.id)}) にマスターが答えました。答えは別のリーダーの番が受けて動きます`,
			),
		]);
		expect(run.sent[0]).toMatch(
			new RegExp(
				`${LEADER_WORDS_HEAD}\n!${String(one.id)} 「承認する」\n\n`,
				"u",
			),
		);
		// Last, what the main leader does with the answer.
		expect(withoutMemory(run.sent[0]!).endsWith(answeredNext(one.id))).toBe(
			true,
		);
		expect(run.sent[0]).toContain("■ エスカレーションの題と本文\n");
		expect(run.sent[0]).toContain("「本番DB」");
		expect(run.started).toHaveLength(1);
		expect(run.started[0]!.label).toBe(`!${String(one.id)} の対応`);
		expect(
			run.started[0]!.text.startsWith(`!${String(one.id)} 「承認する」`),
		).toBe(true);
		expect(run.service.leaderTurns.isFork(anAgentId("fork-1"))).toBe(true);
		// Its turn: working, then idle — its summary reaches the router not.
		run.sent.length = 0;
		run.agents[1] = { ...run.agents[1]!, status: "working" };
		run.service.observe();
		run.agents[1] = { ...run.agents[1]!, status: "idle" };
		run.service.observe();
		await tick();
		expect(run.sent.join("\n")).not.toContain("task の担当に渡した");
	});

	it("never binds the router or a fork to a task", async () => {
		const run = world({ invariant: true });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		run.agents.push({
			id: WORKER,
			name: "worker",
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answers.give(one.id, "承認する");
		await tick();
		expect(run.service.leaderTurns.isFork(anAgentId("fork-1"))).toBe(true);
		const other = run.service.tasks.newTask({ title: "別件" });
		for (const leader of [ORCH, anAgentId("fork-1")]) {
			expect(() => run.service.tasks.bindTask(other.id, leader)).toThrow(
				/はリーダー \(リーダーかその fork\) で、タスクのエージェントにはなりません/u,
			);
			expect(run.store.task(other.id)?.agents).toEqual([]);
		}
	});

	it("shows an answered task 確認中 while its fork handles the answer, and moves it the instant the fork ends with nothing moving", async () => {
		const run = world({ invariant: true });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		run.agents.push({
			id: WORKER,
			name: "worker",
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		const nagged = () =>
			run.sent.some((text) => text.includes("作業が止まっています"));
		const state = () => run.service.states.all().get(task.id)?.kind;
		await run.service.answers.give(one.id, "承認する");
		await tick();
		expect(run.started).toHaveLength(1);
		const fork = run.agents.findIndex((one) => one.id === "fork-1");
		// The fork works on it for half an hour: no stall, however long.
		run.agents[fork] = {
			...run.agents[fork]!,
			status: "working",
			sending: false,
		};
		run.service.observe();
		run.clock.jump(30 * 60_000);
		run.service.observe();
		expect(nagged()).toBe(false);
		// 確認中 from the handler's delivery: the answered question is gone.
		expect(state()).toBe("checking");
		expect(
			escalationsShown(run.service).filter((esc) => esc.state === "open"),
		).toEqual([]);
		// It ended and nothing moves the task: the loop nags its member at
		// once — no grace, never left 放置.
		run.agents[fork] = { ...run.agents[fork]!, status: "idle" };
		run.service.observe();
		await tick();
		run.service.observe();
		expect(nagged()).toBe(true);
		expect(state()).not.toBe("neglected");
	});

	it("gives the person's answer to a leader turn even while the task's member works: 処理中 outranks 確認中", async () => {
		const run = world({ invariant: true });
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		run.agents.push({
			id: WORKER,
			name: "worker",
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.observe();
		// The nag at its bind taken: shown while the member is stopped and
		// nothing is on its way to it (none is shown while it runs).
		await tick();
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
			agentId: WORKER,
		});
		await run.service.answers.give(one.id, "承認する");
		await tick();
		// The member set to work meanwhile.
		const working = run.agents.findIndex((agent) => agent.id === WORKER);
		run.agents[working] = { ...run.agents[working]!, status: "working" };
		run.service.observe();
		// The leader may need to stop or redirect the member: it goes now.
		expect(run.started).toHaveLength(1);
		expect(run.service.states.all().get(task.id)?.kind).toBe("processing");
		const at = run.agents.findIndex((agent) => agent.id === WORKER);
		run.agents[at] = { ...run.agents[at]!, status: "idle" };
		run.service.observe();
		await tick();
		// The member's turn over: the leader's turn on it still runs (確認中).
		expect(run.started).toHaveLength(1);
		expect(run.service.states.all().get(task.id)?.kind).toBe("checking");
	});

	it("puts the check queue on the board: handlers running of their cap, none with fork_deliveries off", async () => {
		const on = world();
		on.service.leaderTurns.assign(ORCH);
		on.service.observe();
		expect(on.service.board.wire().plan.run?.checks).toEqual({
			running: on.started.length,
			limit: FORK_CAP,
			waiting: expect.any(Number),
		});
		const off = world({ forkDeliveries: false });
		off.service.leaderTurns.assign(ORCH);
		off.service.observe();
		expect(off.service.board.wire().plan.run?.checks).toBeUndefined();
	});

	it("with fork_deliveries off, sends the answer to the orchestrator as before", async () => {
		const run = world({ forkDeliveries: false });
		await tick();
		run.service.leaderTurns.assign(ORCH);
		run.service.observe();
		await tick();
		run.sent.length = 0;
		const task = run.service.tasks.newTask({ title: "移行" });
		const one = raiseShown(run.service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown: BODY,
		});
		await tick();
		await run.service.answers.give(one.id, "承認する");
		await tick();
		expect(run.started).toEqual([]);
		// The main leader carries the answer: it gets it there, once — no
		// copy besides; after the words, as
		// DevHub's, what it does with them.
		expect(run.sent.map(withoutMemory)).toEqual([
			`!${String(one.id)} 「承認する」\n${answerAbout({ id: task.id, title: "移行" }, one.id, "本番DB")}`,
			answeredNext(one.id),
		]);
	});
	describe("external gate checks", () => {
		it("gets none for a gate.check answered with task gate wait", async () => {
			const run = world({ invariant: true });
			run.service.leaderTurns.assign(ORCH);
			run.service.observe();
			const task = run.service.tasks.newTask({ title: "後続" });
			const gate = run.service.gates.newGate({
				conditions: [{ kind: "external", what: "Bob の承認" }],
				by: { kind: "party", name: "human: Bob" },
				before: [taskRef(task.id)],
			});
			run.clock.jump(
				run.service.tasks.plan().checkDueAt(gate.id)! + 1 - run.clock.now(),
			);
			run.service.observe();
			await tick();
			const at = run.started.findIndex((one) =>
				one.label.includes("gate.check"),
			);
			expect(at).toBeGreaterThanOrEqual(0);
			const id = anAgentId(`fork-${String(at + 1)}`);
			run.service.gates.waitGate(gate.id, "Slack: まだ返事なし");
			await run.turn(id);
			expect(
				run.to.filter(([agent, text]) => agent === id && text.includes("追跡")),
			).toEqual([]);
		});
	});
	it("says the start's own words (--prompt) as its init: a router turn of the pool like any init, ahead of what waits", async () => {
		const run = world();
		run.service.leaderTurns.assign(ORCH, "はじめに README を読んで");
		await tick();
		expect(run.to).toEqual([
			[ORCH, expect.stringMatching(/^はじめに README を読んで/u)],
		]);
		expect(run.service.leaderTurns.forkList()).toMatchObject([
			{ label: "[devhub.init] の対応", state: "working", agentId: ORCH },
		]);
		expect(
			run.service.lines
				.eventLog(10)
				.filter((one) => one.type === "devhub.init"),
		).toHaveLength(1);
		// Its turn over: off the list.
		await run.turn(ORCH);
		expect(run.service.leaderTurns.forkList()).toEqual([]);
	});

	describe("an escalation's cause, recorded by DevHub", () => {
		const ask = (
			run: ReturnType<typeof world>,
			task: TaskId,
			raisedBy?: AgentId,
		) =>
			run.service.escalations.raise({
				origin: "leader",
				kind: "question",
				recommendation: { text: "承認する", reversible: true },
				taskId: task,
				title: "本番DB",
				markdown: BODY,
				...(raisedBy === undefined ? {} : { raisedBy }),
			});

		it("records the delivery the fork that raised it was handling", async () => {
			const run = world();
			run.service.leaderTurns.assign(ORCH);
			const task = run.service.tasks.newTask({ title: "移行" });
			run.service.events.dispatch({
				type: "person.new_request",
				task,
				text: "移行を進めて",
			});
			await tick();
			// Its delivery's key: the router's own init turn took the first.
			expect(ask(run, task.id, anAgentId("fork-1")).cause).toMatchObject({
				kinds: ["person.new_request"],
				fork: "fork-2",
			});
		});

		it('records what the router was last sent when the router raises it, else its conversation; none when nothing is known (never "unknown")', async () => {
			// Off: nothing has gone to the router yet — the person talks to it.
			const quiet = world({ forkDeliveries: false, launch: true });
			quiet.service.leaderTurns.assign(ORCH);
			const first = quiet.service.tasks.newTask({ title: "移行" });
			expect(ask(quiet, first.id, ORCH).cause).toEqual({
				kinds: ["router"],
				words: "リーダー (マスターとの会話)",
			});
			const run = world({ forkDeliveries: false, invariant: true });
			run.service.leaderTurns.assign(ORCH);
			run.service.observe();
			const other = run.service.tasks.newTask({ title: "別件" });
			run.clock.jump(61_000);
			run.service.observe();
			const cause = ask(run, other.id, ORCH).cause!;
			expect(cause.words.startsWith("リーダー: ")).toBe(true);
			expect(cause.fork).toBeUndefined();
			const third = run.service.tasks.newTask({ title: "三つ目" });
			expect(
				ask(run, third.id, anAgentId("someone-else")).cause,
			).toBeUndefined();
		});

		it("binds the router's to the turn it is in: once the turn on a delivery ended, a call after it is its conversation's, not that stale delivery's (the sim's F9a)", () => {
			const run = world({ forkDeliveries: false, invariant: true });
			run.service.leaderTurns.assign(ORCH);
			run.service.observe();
			const task = run.service.tasks.newTask({ title: "別件" });
			run.clock.jump(61_000);
			run.service.observe();
			const router = run.agents.find((one) => one.id === ORCH)!;
			const status = (to: AgentStatus) => {
				(router as { status: AgentStatus }).status = to;
				run.clock.jump(1_000);
				run.service.observe();
			};
			// Within its turn on what it was sent: that delivery is the cause.
			status("working");
			expect(ask(run, task.id, ORCH).cause!.words).toMatch(/^リーダー: /u);
			// The turn ends; the router acts again on its own (the person's
			// words in its conversation): the delivery is not the cause.
			status("idle");
			status("working");
			const later = run.service.tasks.newTask({ title: "後で" });
			expect(ask(run, later.id, ORCH).cause).toEqual({
				kinds: ["router"],
				words: "リーダー (マスターとの会話)",
			});
		});
	});
});

describe("the service at launch: the router has no session to fork yet", () => {
	it("the person's words while off: init goes to the router at once (what needs its session runs in off too), and the fork once that turn made a session", async () => {
		const sent: string[] = [];
		const started: string[] = [];
		const router = { session: false, status: "idle" as AgentStatus };
		const store = TaskStore.inMemory();
		// Restored: assigned before this launch, no init sent yet.
		store.setOrchestrator(ORCH);
		const service = serviceWith(new HandClock(1_000_000), {
			store,
			agents: () => [
				{
					id: ORCH,
					name: "orchestrator",
					workspaceId: aWorkspaceId("w"),
					status: router.status,
					close: "idle",
					presentation: "gui",
				},
			],
			settings: () => ({
				...DEFAULT_ORCHESTRATOR,
				event_prompt: "/make-progress {EVENT}",
			}),
			deliver: (_agent, text) => {
				sent.push(text);
				return { kind: "written", written: 0 };
			},
			publish: () => undefined,
			forks: {
				problem: () => undefined,
				start: (request) => {
					if (!router.session)
						return Promise.reject(
							new NoRouterSession("the orchestrator has no session yet"),
						);
					started.push(request.label);
					return Promise.resolve(anAgentId(`fork-${String(started.length)}`));
				},
				finished: () => Promise.resolve({ over: true, text: "済み" }),
				close: () => undefined,
			},
			mode: "off",
		});
		const task = service.tasks.newTask({ title: "移行" });
		const one = raiseShown(service, {
			origin: "leader",
			kind: "question",
			recommendation: { text: "承認する", reversible: true },
			taskId: task.id,
			title: "本番DB",
			markdown:
				"## 決めてほしいこと\nどうするか\n\n## マスターに聞く理由\n本番の挙動が変わり、取り消せない",
		});
		// The person answers while off: their words go at once — to a fork,
		// which has no session to fork: held, not failed, not dropped. The
		// router is told of it (one record: the escalation — no screener
		// here, its own title and body — then the words), and its init goes
		// now, off or not: a turn of the pool, its skill invoked.
		await service.answers.give(one.id, "承認する");
		await tick();
		expect(started).toEqual([]);
		expect(sent).toEqual([
			expect.stringMatching(
				new RegExp(
					`^!${String(one.id)} \\(%${String(task.id)}\\) にマスターが答えました。[\\s\\S]*\\n!${String(one.id)} 「承認する」\\n\\n`,
					"u",
				),
			),
			expect.stringMatching(/^\/make-progress \[devhub\.init\]/u),
		]);
		// The copy ends with what the main leader does with the answer.
		expect(withoutMemory(sent[0]!).endsWith(answeredNext(one.id))).toBe(true);
		expect(service.leaderTurns.forkList().map((fork) => fork.state)).toEqual([
			"queued",
			"working",
		]);
		// Its turn on init ends with a session: what waited is forked.
		router.status = "working";
		service.observe();
		router.session = true;
		router.status = "idle";
		service.observe();
		await tick();
		expect(started).toEqual(["!1 の対応"]);
		// Turning on says no second init.
		service.modes.setMode("full");
		await tick();
		expect(
			service.lines.eventLog(50).filter((e) => e.type === "devhub.init"),
		).toHaveLength(1);
	});
});
