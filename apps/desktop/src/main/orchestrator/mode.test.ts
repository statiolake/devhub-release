import { taskSubject } from "../../model/subject.js";
import { HandClock } from "../../model/clock.testKit.js";
import { gateCheck } from "./events.testKit.js";
import { escalationId, taskId, gateId } from "../../model/orchestrationIds.js";
import type { AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { serviceWith } from "./servicePorts.testKit.js";
import { dispatcherIn } from "./events.fixture.js";
/**
 * The Orchestrator's three modes (`mode.ts`): the transitions, the automatic
 * switch on the usage readout, saving's coalescing in the dispatcher, the
 * delivery classes, and off at every launch.
 */

import { describe, expect, it } from "vitest";
import type { UsageLimitsWire } from "../../ipc/usageLimits.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";
import { TaskStore } from "./taskStore.js";
import { EVENT_TYPES, type OrchestratorEvent } from "./events.js";
import { OrchestratorModeControl, savingNotice } from "./mode.js";
import { usageOver, type UsageOver } from "../../model/usageClis.js";
import { theOrchestrator } from "./orchestratorWorld.testKit.js";
import { LAUNCH_MODE } from "../../model/orchestratorModes.js";

const NOW = Date.UTC(2026, 10, 10, 12, 0);
const HOUR = 3_600_000;

function limits(
	windows: readonly {
		cli?: "claude" | "codex";
		window: string;
		durationMinutes?: number;
		of?: string;
		used: number;
		resetsAt?: number;
	}[],
): UsageLimitsWire {
	const clis = (["claude", "codex"] as const).map((cli) => ({
		cli,
		windows: windows
			.filter((one) => (one.cli ?? "claude") === cli)
			.map((one) => ({
				window: one.window,
				...(one.durationMinutes === undefined
					? {}
					: { durationMinutes: one.durationMinutes }),
				...(one.of === undefined ? {} : { of: one.of }),
				usedPercent: one.used,
				...(one.resetsAt === undefined ? {} : { resetsAt: one.resetsAt }),
			})),
	}));
	return { clis };
}

const OVER: UsageOver = {
	cli: "claude",
	window: "5-hour",
	durationMinutes: 300,
	usedPercent: 82,
	threshold: 80,
	resetsAt: NOW + HOUR,
};

describe("the window over the threshold", () => {
	it("is the highest one at or over it, in its current period", () => {
		expect(
			usageOver(
				limits([
					{
						window: "5-hour",
						durationMinutes: 300,
						used: 81,
						resetsAt: NOW + HOUR,
					},
					{
						window: "7-day",
						durationMinutes: 10080,
						used: 90,
						resetsAt: NOW + 72 * HOUR,
					},
				]).clis,
				80,
				NOW,
			),
		).toMatchObject({
			window: "7-day",
			durationMinutes: 10080,
			usedPercent: 90,
			threshold: 80,
		});
	});

	it("counts the weekly and the 5-hour alike, and Codex's too", () => {
		expect(
			usageOver(
				limits([{ window: "7-day", durationMinutes: 10080, used: 80 }]).clis,
				80,
				NOW,
			),
		).toMatchObject({ window: "7-day", durationMinutes: 10080 });
		expect(
			usageOver(
				limits([{ cli: "codex", window: "primary", used: 95 }]).clis,
				80,
				NOW,
			),
		).toMatchObject({ cli: "codex" });
	});

	it("reads Claude's account windows alone: a per-model week full does not save", () => {
		expect(
			usageOver(
				limits([
					{
						window: "7-day Opus",
						durationMinutes: 10080,
						of: "Opus",
						used: 100,
					},
				]).clis,
				80,
				NOW,
			),
		).toBeUndefined();
		expect(
			usageOver(
				limits([
					{
						window: "7-day Opus",
						durationMinutes: 10080,
						of: "Opus",
						used: 100,
					},
					{ window: "5-hour", durationMinutes: 300, used: 85 },
				]).clis,
				80,
				NOW,
			),
		).toMatchObject({
			window: "5-hour",
			durationMinutes: 300,
			usedPercent: 85,
		});
	});

	it("is none below it, or once the window's reset has passed", () => {
		expect(
			usageOver(
				limits([{ window: "5-hour", durationMinutes: 300, used: 79.9 }]).clis,
				80,
				NOW,
			),
		).toBeUndefined();
		expect(
			usageOver(
				limits([
					{
						window: "5-hour",
						durationMinutes: 300,
						used: 99,
						resetsAt: NOW - 1,
					},
				]).clis,
				80,
				NOW,
			),
		).toBeUndefined();
		expect(usageOver([], 80, NOW)).toBeUndefined();
	});
});

describe("the mode's transitions", () => {
	it("starts off at launch", () => {
		expect(LAUNCH_MODE).toBe("off");
		expect(new OrchestratorModeControl(LAUNCH_MODE).mode).toBe("off");
	});

	it("goes where the person chooses, between all three", () => {
		const control = new OrchestratorModeControl(LAUNCH_MODE);
		expect(control.choose("full", undefined)).toEqual([
			{ by: "person", from: "off", to: "full" },
		]);
		expect(control.choose("saving", undefined)).toEqual([
			{ by: "person", from: "full", to: "saving" },
		]);
		expect(control.auto).toBeUndefined();
		expect(control.choose("off", undefined)).toEqual([
			{ by: "person", from: "saving", to: "off" },
		]);
		expect(control.choose("off", undefined)).toEqual([]);
	});

	it("switches full to saving when a window crosses the threshold, and says why", () => {
		const control = new OrchestratorModeControl("full");
		const change = control.observe(OVER);
		expect(change).toEqual({
			by: "usage",
			from: "full",
			to: "saving",
			over: OVER,
		});
		expect(control.mode).toBe("saving");
		expect(control.auto).toEqual(OVER);
		// The person's own words: no key of the settings, no name of a CLI's.
		expect(savingNotice(change!, Date.now())?.summary).toBe(
			"Claude の 5 時間枠が 82% になったため、Orchestrator を Saving に切り替えました。",
		);
	});

	it("goes back to full when the window resets, only if saving was automatic", () => {
		const auto = new OrchestratorModeControl("full");
		auto.observe(OVER);
		expect(auto.observe(undefined)).toEqual({
			by: "usage",
			from: "saving",
			to: "full",
		});
		expect(auto.mode).toBe("full");
		expect(auto.auto).toBeUndefined();

		const chosen = new OrchestratorModeControl("full");
		chosen.choose("saving", OVER);
		expect(chosen.auto).toBeUndefined();
		expect(chosen.observe(undefined)).toBeUndefined();
		expect(chosen.mode).toBe("saving");
	});

	it("keeps a saving the person chose over an automatic one: choosing saving by hand takes the auto away", () => {
		const control = new OrchestratorModeControl("full");
		control.observe(OVER);
		control.choose("saving", OVER);
		expect(control.auto).toBeUndefined();
		expect(control.observe(undefined)).toBeUndefined();
		expect(control.mode).toBe("saving");
	});

	it("never leaves off by itself, over or back under", () => {
		const control = new OrchestratorModeControl("off");
		expect(control.observe(OVER)).toBeUndefined();
		expect(control.observe(undefined)).toBeUndefined();
		expect(control.mode).toBe("off");
	});

	it("leaves a full the person chose out of saving alone until the window is back under", () => {
		const control = new OrchestratorModeControl("full");
		control.observe(OVER);
		expect(control.choose("full", OVER)).toEqual([
			{ by: "person", from: "saving", to: "full" },
		]);
		// Still over, a later reading: the person's full stands.
		expect(control.observe({ ...OVER, usedPercent: 90 })).toBeUndefined();
		expect(control.mode).toBe("full");
		// The window resets, and crosses again: switched once more.
		expect(control.observe(undefined)).toBeUndefined();
		expect(control.observe(OVER)?.to).toBe("saving");
	});

	it("turning on as full from off while over is saving at once, with its reason", () => {
		const control = new OrchestratorModeControl("off");
		expect(control.choose("full", OVER)).toEqual([
			{ by: "person", from: "off", to: "full" },
			{ by: "usage", from: "full", to: "saving", over: OVER },
		]);
		expect(control.auto).toEqual(OVER);
	});
});

function needsAction(n: number): OrchestratorEvent {
	return {
		type: "agent.untasked",
		agent: { id: anAgentId(`${String(n).padStart(8, "0")}-0000`), name: "a" },
		text: "どのタスクにも紐づいていない",
		conditions: [],
	};
}

/** A dispatcher on a clock, `first` dispatched to it as it starts. */
function dispatcher(
	mode: "full" | "saving" | "off",
	first: readonly OrchestratorEvent[] = [needsAction(1)],
) {
	const sent: string[] = [];
	const state = { now: NOW };
	const events = dispatcherIn({
		mode,
		deliver: (_agent, text) => {
			sent.push(text);
		},
		now: () => state.now,
	});
	/** Move the clock: the dispatcher arms nothing. */
	const advance = (ms: number) => {
		state.now += ms;
	};
	for (const event of first) events.dispatch(event);
	return { events, sent, advance };
}

const MIN = 60_000;

describe("saving: full's deliveries, each line on its own, at once", () => {
	const line = (text: string) =>
		`[custom.${text}] — スクリプトか別のツールが送った知らせ (custom.${text}): ${text}`;

	it("sends each line at once as a delivery of its own, as full does: no queue, no interval", () => {
		for (const mode of ["full", "saving"] as const) {
			const run = dispatcher(mode, []);
			for (const text of ["a", "b", "c"])
				run.events.dispatch({ type: `custom.${text}`, text });
			expect(run.sent).toEqual(["a", "b", "c"].map(line));
		}
	});

	it("sends devhub.init, custom.* and timer.review_plan each as its own delivery right away", () => {
		for (const mode of ["full", "saving"] as const) {
			const run = dispatcher(mode, []);
			run.events.dispatch({ type: "devhub.init" });
			run.events.dispatch({ type: "custom.a", text: "a" });
			run.events.dispatch({ type: "timer.review_plan", open: 1, changed: [] });
			expect(run.sent).toHaveLength(3);
			expect(run.sent[0]).toContain("[devhub.init]");
			expect(run.sent[0]).not.toContain("custom.a");
			expect(run.sent[1]).toBe(line("a"));
			expect(run.sent[2]).toContain("[timer.review_plan]");
			expect(run.sent[2]).not.toContain("custom.a");
		}
	});

	it("sends states each on its own, as what else came, never in one message", () => {
		const run = dispatcher("saving", [needsAction(1), needsAction(2)]);
		run.events.dispatch({ type: "custom.x", text: "x" });
		expect(run.sent).toEqual([
			"[agent.untasked] agent=00000001 (a) — どのタスクにも紐づいていない",
			"[agent.untasked] agent=00000002 (a) — どのタスクにも紐づいていない",
			line("x"),
		]);
	});

	it("sends a state line once in saving too, and nothing after on its own: no timer of the dispatcher's sends it again", () => {
		const run = dispatcher("saving");
		expect(run.sent).toEqual([
			"[agent.untasked] agent=00000001 (a) — どのタスクにも紐づいていない",
		]);
		for (let hour = 0; hour < 48; hour++) run.advance(60 * MIN);
		expect(run.sent).toHaveLength(1);
	});

	it("never holds the person's words, nor a start's init", () => {
		const saving = dispatcher("saving", []);
		saving.events.dispatch({
			type: "person.answered",
			task: { id: taskId(9), title: "仕事" },
			escalationId: escalationId(1),
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(saving.sent).toHaveLength(1);
		expect(saving.sent[0]).toContain("!1");
		saving.sent.length = 0;
		saving.events.dispatch({ type: "devhub.init" });
		saving.advance(1_000);
		expect(saving.sent).toHaveLength(1);
		expect(saving.sent[0]).toContain("[devhub.init]");
	});

	it("turning on into saving sends nothing of what came while off: it was dropped, and the ledger says what still stands", () => {
		const run = dispatcher("off");
		expect(run.events.recent(1)[0]).toMatchObject({
			fate: "dropped",
			reason: "off",
		});
		run.events.setMode("saving");
		expect(run.sent).toEqual([]);
	});

	it("sends a timer at its time, alone, the orchestrator's and the settings' alike: each on its own", () => {
		const run = dispatcher("saving", []);
		run.events.dispatch({ type: "custom.batch", text: "b" });
		run.advance(300);
		expect(run.sent).toEqual([
			"[custom.batch] — スクリプトか別のツールが送った知らせ (custom.batch): b",
		]);
		// A minute later, well inside saving's 15 minutes: at once, alone.
		run.advance(MIN);
		run.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "30m",
		});
		run.advance(MIN);
		run.events.dispatch({
			type: "timer.elapsed",
			name: "slack-check",
			interval: "30m",
			source: "settings",
		});
		expect(run.sent).toEqual([
			"[custom.batch] — スクリプトか別のツールが送った知らせ (custom.batch): b",
			expect.stringMatching(/^\[timer\.elapsed\] slack — .*の時刻です/u),
			expect.stringMatching(/^\[timer\.elapsed\] slack-check — .*の時刻です/u),
		]);
	});

	it("drops a timer that fires while off", () => {
		const run = dispatcher("saving", []);
		run.events.dispatch({ type: "custom.x", text: "batch" });
		run.advance(300);
		expect(run.sent).toHaveLength(1);
		run.events.setMode("off");
		const fired = run.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "30m",
		});
		expect(fired).toMatchObject({ fate: "dropped", reason: "off" });
		expect(run.sent).toHaveLength(1);
		run.events.setMode("saving");
		expect(run.sent.join("\n")).not.toContain("[timer.elapsed] slack");
	});
});

function agentLine(id: string): OrchestratorEvent {
	return {
		type: "agent.untasked",
		agent: { id: anAgentId(id), name: id },
		ws: "web",
		text: "どのタスクにも紐づいていない",
		conditions: [],
	};
}

/** One event of every kind the dispatcher handles. */
const EVERY_KIND: Record<string, OrchestratorEvent> = {
	"devhub.init": { type: "devhub.init" },
	"timer.review_plan": {
		type: "timer.review_plan",
		open: 1,
		changed: ["%1 追加"],
	},
	"person.answered": {
		type: "person.answered",
		task: { id: taskId(1), title: "t" },
		escalationId: escalationId(1),
		title: "q",
		agents: [],
		answers: [{ text: "はい" }],
	},
	"person.new_request": {
		type: "person.new_request",
		task: { id: taskId(2), title: "依頼" },
		text: "調べて",
	},
	"person.instructed": {
		type: "person.instructed",
		at: 1,
		task: { id: taskId(4), title: "誰もいない" },
		text: "先にテストを",
	},
	"task.notice": {
		type: "task.notice",
		task: { id: taskId(4), title: "誰もいない" },
		text: "メンバーを付けて進める",
		conditions: [
			{
				subject: taskSubject(taskId(4)),
				kind: "start_member",
				marks: null,
				text: "メンバーを付けて進める",
			},
		],
	},
	"person.changed_priority": {
		type: "person.changed_priority",
		pairs: [[taskId(2), taskId(1)]],
	},
	"person.manage_agent": {
		type: "person.manage_agent",
		agent: { id: anAgentId("w2"), name: "x" },
		ws: "web",
		status: "idle",
	},
	"agent.untasked": agentLine("a"),
	"gate.check": gateCheck([{ id: gateId(9) }]),
	"timer.elapsed": {
		type: "timer.elapsed",
		name: "sweep",
		interval: "30m",
	},
	"custom.*": { type: "custom.x", text: "y" },
	"devhub.*": { type: "devhub.gate_removed", text: "ゲートを外した" },
};

/** What becomes of one event in `mode`, on a dispatcher of its own. */
function fateIn(
	mode: "full" | "saving" | "off",
	event: OrchestratorEvent,
): "at_once" | "dropped" {
	const events = dispatcherIn({ mode, deliver: () => ({}), now: () => NOW });
	const entry = events.dispatch(event);
	return entry.fate === "delivered" ? "at_once" : "dropped";
}

describe("every kind in every mode", () => {
	it("goes at once or is dropped: nothing waits, the person's acts go in every mode", () => {
		const table = Object.fromEntries(
			Object.entries(EVERY_KIND).map(([kind, event]) => [
				kind,
				(["full", "saving", "off"] as const).map((mode) => fateIn(mode, event)),
			]),
		);
		expect(table).toEqual({
			// What the person did: at once, alone, in every mode.
			"person.answered": ["at_once", "at_once", "at_once"],
			"person.new_request": ["at_once", "at_once", "at_once"],
			"person.instructed": ["at_once", "at_once", "at_once"],
			"person.manage_agent": ["at_once", "at_once", "at_once"],
			"person.changed_priority": ["at_once", "at_once", "at_once"],
			// Everything else at once in full and saving alike, and dropped
			// while off — never kept for later (there is no queue). The
			// loop's own lines ask first (`takes`) and are not dispatched
			// while off: their rows stay due for the pass that turns it on.
			"devhub.init": ["at_once", "at_once", "dropped"],
			"timer.review_plan": ["at_once", "at_once", "dropped"],
			"task.notice": ["at_once", "at_once", "dropped"],
			"agent.untasked": ["at_once", "at_once", "dropped"],
			"gate.check": ["at_once", "at_once", "dropped"],
			"custom.*": ["at_once", "at_once", "dropped"],
			"devhub.*": ["at_once", "at_once", "dropped"],
			"timer.elapsed": ["at_once", "at_once", "dropped"],
		});
	});

	it("covers every type DevHub emits", () => {
		const kinds = Object.keys(EVERY_KIND);
		for (const type of EVENT_TYPES)
			expect(
				kinds.some(
					(kind) =>
						kind === type ||
						kind.startsWith(`${type} `) ||
						// DevHub's own lines go alike.
						(kind === "devhub.*" && type.startsWith("devhub.")),
				),
			).toBe(true);
	});

	it("takes what would go, read only: the person's acts in every mode, the rest only while on", () => {
		const events = dispatcherIn({ mode: "off", deliver: () => ({}) });
		for (const [kind, event] of Object.entries(EVERY_KIND))
			expect(events.takes(event)).toBe(kind.startsWith("person."));
		expect(events.recent(10)).toEqual([]);
		events.setMode("full");
		for (const event of Object.values(EVERY_KIND))
			expect(events.takes(event)).toBe(true);
	});
});

describe("off: the timers are off, the person's answers go", () => {
	const settingsTimer: OrchestratorEvent = {
		type: "timer.elapsed",
		name: "slack",
		interval: "30m",
		source: "settings",
	};

	it("drops a settings timer that fires while off, logged, and sends nothing of it on turning on", () => {
		const run = dispatcher("off", []);
		const entry = run.events.dispatch(settingsTimer);
		expect(entry).toMatchObject({ fate: "dropped", reason: "off" });
		expect(run.events.recent(1)[0]).toBe(entry);
		run.events.setMode("full");
		expect(run.sent.join("\n")).not.toContain("timer.elapsed");
		// On, the next firing goes on its time, alone.
		run.events.dispatch(settingsTimer);
		expect(run.sent.at(-1)).toMatch(
			/^\[timer\.elapsed\] slack — タイマー「slack」/u,
		);
	});

	it("drops a state line dispatched while off: turning on sends nothing of it", () => {
		const run = dispatcher("off", [gateCheck([{ id: gateId(1) }])]);
		expect(run.sent).toEqual([]);
		run.events.setMode("full");
		expect(run.sent).toEqual([]);
	});

	it("delivers what the person did while off, as in full — a request too; the rest is dropped", () => {
		const run = dispatcher("off", []);
		run.events.dispatch({
			type: "person.answered",
			task: { id: taskId(9), title: "仕事" },
			escalationId: escalationId(1),
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		run.events.dispatch({
			type: "person.new_request",
			task: { id: taskId(3), title: "依頼" },
			text: "調べて",
		});
		run.events.dispatch({ type: "custom.x", text: "y" });
		expect(run.sent).toEqual([
			expect.stringMatching(/^!1 「はい」\n/u),
			expect.stringContaining("%3 マスターからの依頼"),
		]);
		expect(run.events.recent(1)[0]).toMatchObject({
			fate: "dropped",
			reason: "off",
		});
		run.events.setMode("full");
		expect(run.sent).toHaveLength(2);
	});

	it("keeps nothing with no orchestrator running, an answer neither: off or on, one starting later is sent none of it", () => {
		const who: { id: AgentId | undefined } = { id: undefined };
		const sent: string[] = [];
		const events = dispatcherIn({
			mode: "off",
			orchestrator: () => who.id,
			deliver: (_agent, text) => {
				sent.push(text);
			},
		});
		// The answer is the task's `escalationAnswers`, given by the loop's
		// `turn` once one runs (`orchestratorService.test.ts`).
		const entry = events.dispatch({
			type: "person.answered",
			task: { id: taskId(9), title: "仕事" },
			escalationId: escalationId(1),
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(entry.fate).toBe("dropped");
		expect(events.dispatch(settingsTimer).fate).toBe("dropped");
		who.id = anAgentId("orch");
		events.setMode("full");
		expect(sent).toEqual([]);
		expect(entry.fate).toBe("dropped");
	});
});

describe("the service's mode", () => {
	function service(mode?: "full" | "saving" | "off") {
		const sent: string[] = [];
		const changes: string[] = [];
		const clock = new HandClock(NOW);
		const settings = { ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" };
		const run = serviceWith(clock, {
			store: TaskStore.inMemory(),
			agents: () => [theOrchestrator(anAgentId("orch"))],
			settings: () => settings,
			deliver: (_agent, { text }) => {
				sent.push(text);
				return { kind: "written", written: 0 };
			},
			publish: () => undefined,
			modeChanged: (change, auto) => {
				changes.push(
					`${change.by}:${change.from}->${change.to}${auto === undefined ? "" : " auto"}`,
				);
			},
			mode: mode ?? LAUNCH_MODE,
		});
		return { run, sent, changes, settings, clock };
	}

	it("is off at launch: nothing is delivered, init included, until turned on", () => {
		const { run, sent } = service();
		expect(run.modes.mode).toBe("off");
		expect(run.board.wire()).toMatchObject({ mode: "off" });
		run.leaderTurns.assign(anAgentId("orch"));
		run.observe();
		expect(sent).toHaveLength(0);
		run.modes.setMode("full");
		expect(sent.join("\n")).toContain("[devhub.init]");
	});

	it("on the turn-on, says the owed init first, then a review that came due while off", () => {
		const { run, sent, clock } = service();
		run.leaderTurns.assign(anAgentId("orch"));
		run.tasks.newTask({ title: "仕事" });
		clock.advance(2 * HOUR);
		run.observe();
		expect(sent).toHaveLength(0);
		run.modes.setMode("full");
		const init = sent.findIndex((one) => one.includes("[devhub.init]"));
		const review = sent.findIndex((one) => one.includes("[timer.review_plan]"));
		expect(init).toBeGreaterThanOrEqual(0);
		expect(review).toBeGreaterThan(init);
	});

	it("switches on the readout, and back on its reset, saying so", () => {
		const { run, changes } = service("full");
		run.modes.observeUsage(
			limits([
				{
					window: "5-hour",
					durationMinutes: 300,
					used: 85,
					resetsAt: NOW + HOUR,
				},
			]).clis,
		);
		expect(run.modes.mode).toBe("saving");
		expect(run.modes.autoSaving?.usedPercent).toBe(85);
		// Not how full it is: that moves with every reading, and the board does not.
		const board = run.board.wire();
		expect(board.autoSaving).toEqual({
			cli: "claude",
			window: "5-hour",
			durationMinutes: 300,
			threshold: 80,
			resetsAt: NOW + HOUR,
		});
		run.modes.observeUsage(
			limits([
				{
					window: "5-hour",
					durationMinutes: 300,
					used: 86,
					resetsAt: NOW + HOUR,
				},
			]).clis,
		);
		expect(run.modes.autoSaving?.usedPercent).toBe(86);
		expect(run.board.wire()).toEqual(board);
		run.modes.observeUsage(
			limits([
				{
					window: "5-hour",
					durationMinutes: 300,
					used: 3,
					resetsAt: NOW + 6 * HOUR,
				},
			]).clis,
		);
		expect(run.modes.mode).toBe("full");
		expect(run.board.wire().autoSaving).toBeUndefined();
		expect(changes).toEqual(["usage:full->saving auto", "usage:saving->full"]);
	});

	it("reads saving_threshold as it is now", () => {
		const { run, settings } = service("full");
		run.modes.observeUsage(
			limits([{ window: "7-day", durationMinutes: 10080, used: 85 }]).clis,
		);
		expect(run.modes.mode).toBe("saving");
		(settings as { saving_threshold: number }).saving_threshold = 90;
		run.modes.settingsChanged();
		expect(run.modes.mode).toBe("full");
	});

	it("is turned on, as full, by starting a leader, and one that is on is kept", () => {
		const off = service();
		off.run.startLeading(anAgentId("orch"), "はじめて");
		expect(off.run.modes.mode).toBe("full");
		expect(off.run.orchestratorAgentId).toBe("orch");
		expect(off.sent.join("\n")).toContain("はじめて");
		const saving = service();
		saving.run.modes.setMode("saving");
		saving.run.startLeading(anAgentId("orch"), undefined);
		expect(saving.run.modes.mode).toBe("saving");
	});

	it("never turns an off one on, whatever the readout", () => {
		const { run } = service();
		run.modes.observeUsage(
			limits([{ window: "5-hour", durationMinutes: 300, used: 99 }]).clis,
		);
		run.modes.observeUsage(
			limits([{ window: "5-hour", durationMinutes: 300, used: 1 }]).clis,
		);
		expect(run.modes.mode).toBe("off");
	});
});

describe("the nightly switch (switchOff)", () => {
	it("turns full or saving off, forgets an automatic saving, and leaves off as it is", () => {
		const control = new OrchestratorModeControl("full");
		expect(control.switchOff(5)).toEqual({
			by: "clock",
			from: "full",
			to: "off",
			at: 5,
		});
		expect(control.mode).toBe("off");
		expect(control.switchOff(6)).toBeUndefined();
		const saving = new OrchestratorModeControl("saving");
		expect(saving.switchOff(7)?.from).toBe("saving");
		expect(saving.auto).toBeUndefined();
	});
});
