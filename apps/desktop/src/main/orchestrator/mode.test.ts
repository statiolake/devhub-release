/**
 * The Orchestrator's three modes (`mode.ts`): the transitions, the automatic
 * switch on the usage readout, saving's coalescing in the dispatcher, the
 * delivery classes, and off at every launch.
 */

import { describe, expect, it } from "vitest";
import type { UsageLimitsWire } from "../../ipc/contract.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/orchestratorSettings.js";
import { TaskStore } from "./taskStore.js";
import {
	BATCH_WINDOW_MS,
	EVENT_TYPES,
	EventDispatcher,
	type StateType,
	type OrchestratorEvent,
} from "./events.js";
import {
	LAUNCH_MODE,
	OrchestratorModeControl,
	DELIVERY_CLASSES,
	SAVING_INTERVAL_FACTOR,
	byPerson,
	deliveryClassOf,
	deliveryKindOf,
	goesWhileOff,
	savingNotice,
	usageOver,
	type DeliveryKind,
	type UsageOver,
} from "./mode.js";
import { OrchestratorService } from "./orchestratorService.js";

const NOW = Date.UTC(2026, 10, 10, 12, 0);
const HOUR = 3_600_000;

function limits(
	windows: readonly {
		cli?: "claude" | "codex";
		window: string;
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
				usedPercent: one.used,
				...(one.resetsAt === undefined ? {} : { resetsAt: one.resetsAt }),
			})),
	}));
	return { clis };
}

const OVER: UsageOver = {
	cli: "claude",
	window: "5-hour",
	usedPercent: 82,
	threshold: 80,
	resetsAt: NOW + HOUR,
};

describe("the window over the threshold", () => {
	it("is the highest one at or over it, in its current period", () => {
		expect(
			usageOver(
				limits([
					{ window: "5-hour", used: 81, resetsAt: NOW + HOUR },
					{ window: "7-day", used: 90, resetsAt: NOW + 72 * HOUR },
				]),
				80,
				NOW,
			),
		).toMatchObject({ window: "7-day", usedPercent: 90, threshold: 80 });
	});

	it("counts the weekly and the 5-hour alike, and Codex's too", () => {
		expect(
			usageOver(limits([{ window: "7-day", used: 80 }]), 80, NOW),
		).toMatchObject({ window: "7-day" });
		expect(
			usageOver(
				limits([{ cli: "codex", window: "primary", used: 95 }]),
				80,
				NOW,
			),
		).toMatchObject({ cli: "codex" });
	});

	it("is none below it, or once the window's reset has passed", () => {
		expect(
			usageOver(limits([{ window: "5-hour", used: 79.9 }]), 80, NOW),
		).toBeUndefined();
		expect(
			usageOver(
				limits([{ window: "5-hour", used: 99, resetsAt: NOW - 1 }]),
				80,
				NOW,
			),
		).toBeUndefined();
		expect(usageOver({ clis: [] }, 80, NOW)).toBeUndefined();
	});
});

describe("the mode's transitions", () => {
	it("starts off at launch", () => {
		expect(LAUNCH_MODE).toBe("off");
		expect(new OrchestratorModeControl().mode).toBe("off");
	});

	it("goes where the person chooses, between all three", () => {
		const control = new OrchestratorModeControl();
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
		expect(savingNotice(change!)).toBe(
			"Orchestrator switched to saving: Claude's 5-hour window is at 82% (saving_threshold 80%). Deliveries are coalesced over a longer window (3 × delivery_interval); nothing is dropped. It goes back to full when the window resets.",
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
		type: "item.unowned",
		subject: {
			kind: "issue",
			item: { repo: "acme/app", number: n, url: `https://x/${String(n)}` },
		},
		breach: { clause: "unowned" },
	};
}

/** A dispatcher on a clock, the invariant standing with what `standing` holds. */
function dispatcher(
	mode: "full" | "saving" | "off",
	standing: { now: readonly OrchestratorEvent[] } = { now: [needsAction(1)] },
) {
	const sent: string[] = [];
	const state = { now: NOW };
	const timers: { at: number; run: () => void }[] = [];
	const events = new EventDispatcher({
		mode,
		orchestrator: () => "orch",
		settings: () => ({
			event_prompt: "{EVENT}",
			init_prompt: undefined,
			events: ["*"],
			delivery_interval: "5m",
		}),
		deliver: (_agent, text) => sent.push(text),
		standing: () => standing.now,
		now: () => state.now,
		setTimer: (ms, run) => {
			const timer = { at: state.now + ms, run };
			timers.push(timer);
			return {
				cancel: () => {
					timers.splice(timers.indexOf(timer), 1);
				},
			};
		},
	});
	const advance = (ms: number) => {
		const until = state.now + ms;
		for (;;) {
			const next = timers
				.filter((one) => one.at <= until)
				.sort((a, b) => a.at - b.at)[0];
			if (next === undefined) break;
			state.now = next.at;
			timers.splice(timers.indexOf(next), 1);
			next.run();
		}
		state.now = until;
	};
	return { events, sent, advance, standing };
}

const MIN = 60_000;

describe("saving: coalescing, nothing else", () => {
	it("gathers a burst over SAVING_INTERVAL_FACTOR times delivery_interval; full sends each at once", () => {
		expect(SAVING_INTERVAL_FACTOR).toBe(3);
		const full = dispatcher("full", { now: [] });
		for (const text of ["a", "b", "c"])
			full.events.dispatch({ type: `custom.${text}`, text });
		expect(full.sent).toHaveLength(3);
		for (const [mode, gap] of [["saving", 15]] as const) {
			const run = dispatcher(mode, { now: [] });
			run.events.dispatch({ type: "custom.a", text: "a" });
			run.advance(BATCH_WINDOW_MS);
			expect(run.sent).toEqual([
				"[custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
			]);
			// A burst of edges right after: one batch, at the interval's end.
			for (const text of ["b", "c", "d"]) {
				run.advance(MIN);
				run.events.dispatch({ type: `custom.${text}`, text });
			}
			run.advance((gap - 3) * MIN - BATCH_WINDOW_MS - 1);
			expect(run.sent).toHaveLength(1);
			run.advance(BATCH_WINDOW_MS + 1);
			expect(run.sent).toEqual([
				"[custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
				"[custom.b] — スクリプトか別のツールが送った知らせ (custom.b): b\n[custom.c] — スクリプトか別のツールが送った知らせ (custom.c): c\n[custom.d] — スクリプトか別のツールが送った知らせ (custom.d): d",
			]);
		}
	});

	it("holds nothing by the work in progress: every line goes with the next batch", () => {
		const run = dispatcher("saving", {
			now: [needsAction(1), needsAction(2)],
		});
		run.events.dispatch({ type: "custom.x", text: "y" });
		run.events.dispatch({
			type: "escalation.withdrawn",
			task: { id: 3, title: "t" },
			escalationId: 1,
			title: "q",
			reasons: ["task=3 が変わった"],
		});
		run.advance(BATCH_WINDOW_MS);
		expect(run.sent).toHaveLength(1);
		expect(run.sent[0]!.split("\n")).toHaveLength(4);
		expect(run.events.held()).toEqual([]);
	});

	it("says a standing subject once in saving too, and never again: no reminder", () => {
		const run = dispatcher("saving");
		run.events.flush();
		expect(run.sent).toEqual([
			"[item.unowned] issue=acme/app#1 — 誰も扱っていない",
		]);
		for (let hour = 0; hour < 48; hour++) run.advance(60 * MIN);
		expect(run.sent).toHaveLength(1);
	});

	it("never holds the person's words, nor a start's init", () => {
		const saving = dispatcher("saving");
		saving.events.dispatch({
			type: "escalation_answered",
			task: { id: 9, title: "仕事" },
			escalationId: 1,
			title: "t",
			agents: [],
		});
		expect(saving.sent).toHaveLength(1);
		expect(saving.sent[0]).toContain("esc=1");
		saving.sent.length = 0;
		saving.events.dispatch({ type: "init" });
		saving.advance(1_000);
		expect(saving.sent).toHaveLength(1);
		expect(saving.sent[0]).toContain("[init]");
	});

	it("turning on into saving sends at once what came while off", () => {
		const run = dispatcher("off");
		expect(run.events.setMode("saving")).toBe(1);
		expect(run.sent).toEqual([
			"[item.unowned] issue=acme/app#1 — 誰も扱っていない",
		]);
	});

	it("leaving saving for full looks again at once, at full's interval", () => {
		const run = dispatcher("saving", { now: [] });
		run.events.dispatch({ type: "custom.a", text: "a" });
		run.advance(BATCH_WINDOW_MS);
		run.events.dispatch({ type: "custom.b", text: "b" });
		run.advance(5 * MIN);
		expect(run.sent).toHaveLength(1);
		run.events.setMode("full");
		expect(run.sent).toEqual([
			"[custom.a] — スクリプトか別のツールが送った知らせ (custom.a): a",
			"[custom.b] — スクリプトか別のツールが送った知らせ (custom.b): b",
		]);
	});

	it("sends a timer at its time, alone, the orchestrator's and the settings' alike: not batched, not held by the interval", () => {
		const run = dispatcher("saving", { now: [] });
		run.events.dispatch({ type: "custom.batch", text: "b" });
		run.advance(BATCH_WINDOW_MS);
		expect(run.sent).toEqual([
			"[custom.batch] — スクリプトか別のツールが送った知らせ (custom.batch): b",
		]);
		// A minute later, well inside saving's 15 minutes: at once, alone.
		run.advance(MIN);
		run.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "30m",
			source: "session",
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
			expect.stringMatching(
				/^\[timer\.elapsed\] slack — .*orchestrator timer set/u,
			),
			expect.stringMatching(/^\[timer\.elapsed\] slack-check — .*settings/u),
		]);
	});

	it("drops a timer that fires while off", () => {
		const run = dispatcher("saving", { now: [] });
		run.events.dispatch({ type: "custom.x", text: "batch" });
		run.advance(BATCH_WINDOW_MS);
		expect(run.sent).toHaveLength(1);
		run.events.setMode("off");
		const fired = run.events.dispatch({
			type: "timer.elapsed",
			name: "slack",
			interval: "30m",
			source: "session",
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
		subject: { kind: "agent", agent: { id, name: id } },
		ws: "web",
		breach: { clause: "untasked" },
	};
}

/** A plan node's change, as the service reads it. */
function planLine(
	type: StateType,
	node: string,
	clause: "stalled" | "check_due" | "maybe_done",
): OrchestratorEvent {
	return {
		type,
		subject: { kind: "plan", node, key: `${node} ${clause}` },
		breach: { clause, detail: "…" },
	};
}

/** One event of every kind the dispatcher handles. */
const EVERY_KIND: Record<DeliveryKind, OrchestratorEvent> = {
	init: { type: "init" },
	"plan.review": { type: "plan.review", open: 1, changed: ["task=1 追加"] },
	escalation_answered: {
		type: "escalation_answered",
		task: { id: 1, title: "t" },
		escalationId: 1,
		title: "q",
		agents: [],
		answers: [{ text: "はい" }],
	},
	"task.human_direct": {
		type: "task.human_direct",
		agent: { id: "w", name: "worker" },
		messages: [{ text: "止めて" }],
	},
	request: { type: "request", task: { id: 2, title: "依頼" }, text: "調べて" },
	agent_managed: {
		type: "agent_managed",
		agent: { id: "w2", name: "x" },
		ws: "web",
		status: "idle",
	},
	agent_unmanaged: {
		type: "agent_unmanaged",
		agent: { id: "w3", name: "y" },
		ws: "web",
		status: "idle",
	},
	"task.idle": {
		type: "task.idle",
		subject: { kind: "task", task: { id: 3, title: "t" } },
		breach: { clause: "idle" },
	},
	"gate.stalled": planLine("gate.stalled", "g1", "stalled"),
	"agent.untasked": agentLine("a"),
	"item.unowned": needsAction(1),
	"gate.check": planLine("gate.check", "g9", "check_due"),
	"task.maybe_done": planLine("task.maybe_done", "t7", "maybe_done"),
	"escalation.withdrawn": {
		type: "escalation.withdrawn",
		task: { id: 8, title: "t" },
		escalationId: 3,
		title: "q",
		reasons: ["task=8 が変わった"],
	},
	"timer.elapsed timer set": {
		type: "timer.elapsed",
		name: "slack",
		interval: "30m",
		source: "session",
	},
	"timer.elapsed settings": {
		type: "timer.elapsed",
		name: "sweep",
		interval: "30m",
	},
	"custom.*": { type: "custom.x", text: "y" },
};

/**
 * What becomes of one event in `mode`, on a dispatcher of its own: sent at
 * once as its own message, with the next batch, held, or dropped.
 */
function fateIn(
	mode: "full" | "saving" | "off",
	event: OrchestratorEvent,
): "at_once" | "batch" | "held" | "dropped" {
	const state = { now: NOW };
	const timers: { at: number; run: () => void }[] = [];
	const events = new EventDispatcher({
		mode,
		orchestrator: () => "orch",
		settings: () => ({
			event_prompt: "{EVENT}",
			init_prompt: undefined,
			events: ["*"],
			delivery_interval: "5m",
		}),
		deliver: () => undefined,
		now: () => state.now,
		setTimer: (ms, run) => {
			const timer = { at: state.now + ms, run };
			timers.push(timer);
			return {
				cancel: () => {
					timers.splice(timers.indexOf(timer), 1);
				},
			};
		},
	});
	const entry = events.dispatch(event);
	if (entry.fate === "delivered") return "at_once";
	if (entry.fate === "dropped") return "dropped";
	state.now += BATCH_WINDOW_MS;
	for (const timer of timers.filter((one) => one.at <= state.now)) {
		timers.splice(timers.indexOf(timer), 1);
		timer.run();
	}
	// Narrowed above; the timers move it.
	return (entry.fate as string) === "delivered" ? "batch" : "held";
}

describe("every class in every mode", () => {
	it("goes, waits or is dropped as the modes table says", () => {
		const table = Object.fromEntries(
			Object.entries(EVERY_KIND).map(([kind, event]) => [
				kind,
				(["full", "saving", "off"] as const).map((mode) => fateIn(mode, event)),
			]),
		);
		expect(table).toEqual({
			// What the person did: at once, alone, in every mode.
			escalation_answered: ["at_once", "at_once", "at_once"],
			"task.human_direct": ["at_once", "at_once", "at_once"],
			request: ["at_once", "at_once", "at_once"],
			agent_managed: ["at_once", "at_once", "at_once"],
			agent_unmanaged: ["at_once", "at_once", "at_once"],
			// Everything else goes at once in full, is batched in saving, and
			// is held while off: the events, the states and both.
			init: ["at_once", "batch", "held"],
			"escalation.withdrawn": ["at_once", "batch", "held"],
			"plan.review": ["at_once", "batch", "held"],
			"task.idle": ["at_once", "batch", "held"],
			"gate.stalled": ["at_once", "batch", "held"],
			"agent.untasked": ["at_once", "batch", "held"],
			"item.unowned": ["at_once", "batch", "held"],
			"gate.check": ["at_once", "batch", "held"],
			"task.maybe_done": ["at_once", "batch", "held"],
			"custom.*": ["at_once", "batch", "held"],
			// The timers: on time; off with the mode.
			"timer.elapsed timer set": ["at_once", "at_once", "dropped"],
			"timer.elapsed settings": ["at_once", "at_once", "dropped"],
		});
		for (const [kind, event] of Object.entries(EVERY_KIND))
			expect(deliveryKindOf(event)).toBe(kind);
		expect(goesWhileOff(EVERY_KIND.request)).toBe("at_once");
		expect(goesWhileOff(EVERY_KIND["task.maybe_done"])).toBe("held");
		expect(goesWhileOff(EVERY_KIND["custom.*"])).toBe("held");
		expect(goesWhileOff(EVERY_KIND["timer.elapsed settings"])).toBe("dropped");
		expect(byPerson(EVERY_KIND.agent_managed)).toBe(true);
		expect(byPerson(EVERY_KIND.init)).toBe(false);
	});
});

describe("the delivery classes", () => {
	it("classifies every kind of line, explicitly", () => {
		expect(DELIVERY_CLASSES).toEqual({
			init: "batched",
			"plan.review": "batched",
			escalation_answered: "by_person",
			"task.human_direct": "by_person",
			request: "by_person",
			agent_managed: "by_person",
			agent_unmanaged: "by_person",
			"escalation.withdrawn": "batched",
			"task.idle": "both",
			"gate.stalled": "state",
			"agent.untasked": "state",
			"item.unowned": "state",
			"gate.check": "state",
			"task.maybe_done": "both",
			"timer.elapsed timer set": "on_time",
			"timer.elapsed settings": "on_time",
			"custom.*": "batched",
		});
		// Every type DevHub emits has its kind.
		const kinds = Object.keys(DELIVERY_CLASSES);
		for (const type of EVENT_TYPES)
			expect(
				kinds.some((kind) => kind === type || kind.startsWith(`${type} `)),
			).toBe(true);
		expect(deliveryClassOf(EVERY_KIND["task.idle"])).toBe("both");
		expect(deliveryKindOf(EVERY_KIND["gate.stalled"])).toBe("gate.stalled");
		expect(deliveryKindOf(EVERY_KIND["escalation.withdrawn"])).toBe(
			"escalation.withdrawn",
		);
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
		const run = dispatcher("off");
		const entry = run.events.dispatch(settingsTimer);
		expect(entry).toMatchObject({ fate: "dropped", reason: "off" });
		expect(run.events.held()).toEqual([]);
		expect(run.events.recent(1)[0]).toBe(entry);
		run.events.setMode("full");
		expect(run.sent.join("\n")).not.toContain("timer.elapsed");
		// On, the next firing goes on its time, alone.
		run.events.dispatch(settingsTimer);
		expect(run.sent.at(-1)).toMatch(
			/^\[timer\.elapsed\] slack — タイマー「slack」/u,
		);
	});

	it("holds a task freed while off: a time gate is met whatever the mode, what it frees waits as state does", () => {
		const run = dispatcher("off", {
			now: [
				{
					type: "task.idle",
					subject: { kind: "task", task: { id: 5, title: "UI" } },
					breach: { clause: "unowned", onset: "gate=1 met (time …)" },
				},
			],
		});
		run.events.flush();
		expect(run.sent).toEqual([]);
		run.events.setMode("full");
		expect(run.sent.join("\n")).toContain(
			"[task.idle] task=5「UI」 — gate=1 met (time …)",
		);
	});

	it("delivers what the person did while off, as in full — a request too; the rest waits for on", () => {
		const run = dispatcher("off");
		run.events.dispatch({
			type: "escalation_answered",
			task: { id: 9, title: "仕事" },
			escalationId: 1,
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		run.events.dispatch({
			type: "task.human_direct",
			task: { id: 2, title: "u" },
			agent: { id: "w", name: "worker" },
			messages: [{ text: "こちらで進めて" }],
		});
		run.events.dispatch({
			type: "request",
			task: { id: 3, title: "依頼" },
			text: "調べて",
		});
		run.events.dispatch({ type: "custom.x", text: "y" });
		expect(run.sent).toEqual([
			"esc=1 「はい」",
			expect.stringContaining("こちらで進めて"),
			expect.stringContaining("task=3 人からの依頼"),
		]);
		expect(run.events.held().map((one) => one.type)).toEqual(["custom.x"]);
		run.events.setMode("full");
		expect(run.sent[3]).toContain("[custom.x]");
	});

	it("keeps an answer with no orchestrator running until one starts, off or on", () => {
		const who: { id: string | undefined } = { id: undefined };
		const sent: string[] = [];
		const events = new EventDispatcher({
			mode: "off",
			orchestrator: () => who.id,
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				events: ["*"],
				delivery_interval: "5m",
			}),
			deliver: (_agent, text) => sent.push(text),
		});
		const entry = events.dispatch({
			type: "escalation_answered",
			task: { id: 9, title: "仕事" },
			escalationId: 1,
			title: "t",
			agents: [],
			answers: [{ text: "はい" }],
		});
		expect(entry.fate).toBe("pending");
		expect(events.dispatch(settingsTimer).fate).toBe("dropped");
		events.flush();
		expect(sent).toEqual([]);
		who.id = "orch";
		events.flush();
		expect(sent).toEqual(["esc=1 「はい」"]);
		expect(entry.fate).toBe("delivered");
	});
});

describe("the service's mode", () => {
	function service(mode?: "full" | "saving" | "off") {
		const sent: string[] = [];
		const changes: string[] = [];
		const clock = { now: NOW };
		const settings = { ...DEFAULT_ORCHESTRATOR, event_prompt: "{EVENT}" };
		const run = new OrchestratorService({
			store: TaskStore.inMemory(),
			agents: () => [
				{
					id: "orch",
					name: "orchestrator",
					workspaceId: "w",
					workspaceLabel: "w",
					status: "idle",
					stopping: false,
				},
			],
			settings: () => settings,
			startProblem: () => undefined,
			deliver: (_agent, text) => sent.push(text),
			publish: () => undefined,
			modeChanged: (change, auto) => {
				changes.push(
					`${change.by}:${change.from}->${change.to}${auto === undefined ? "" : " auto"}`,
				);
			},
			now: () => clock.now,
			...(mode === undefined ? {} : { mode }),
		});
		return { run, sent, changes, settings, clock };
	}

	it("is off at launch: nothing is delivered, init included, until turned on", () => {
		const { run, sent } = service();
		expect(run.mode).toBe("off");
		expect(run.wire()).toMatchObject({ mode: "off", paused: true });
		run.assign("orch");
		run.observe();
		expect(sent).toHaveLength(0);
		run.setMode("full");
		expect(sent.join("\n")).toContain("[init]");
	});

	it("switches on the readout, and back on its reset, saying so", () => {
		const { run, changes } = service("full");
		run.observeUsage(
			limits([{ window: "5-hour", used: 85, resetsAt: NOW + HOUR }]),
		);
		expect(run.mode).toBe("saving");
		expect(run.wire().autoSaving).toMatchObject({
			window: "5-hour",
			usedPercent: 85,
			threshold: 80,
		});
		run.observeUsage(
			limits([{ window: "5-hour", used: 3, resetsAt: NOW + 6 * HOUR }]),
		);
		expect(run.mode).toBe("full");
		expect(run.wire().autoSaving).toBeUndefined();
		expect(changes).toEqual(["usage:full->saving auto", "usage:saving->full"]);
	});

	it("reads saving_threshold as it is now", () => {
		const { run, settings } = service("full");
		run.observeUsage(limits([{ window: "7-day", used: 85 }]));
		expect(run.mode).toBe("saving");
		(settings as { saving_threshold: number }).saving_threshold = 90;
		run.settingsChanged();
		expect(run.mode).toBe("full");
	});

	it("never turns an off one on, whatever the readout", () => {
		const { run } = service();
		run.observeUsage(limits([{ window: "5-hour", used: 99 }]));
		run.observeUsage(limits([{ window: "5-hour", used: 1 }]));
		expect(run.mode).toBe("off");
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
