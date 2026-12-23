import { anAgentId } from "../../model/ids.testKit.js";
import { dispatcherIn } from "./events.fixture.js";
import { describe, expect, it } from "vitest";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import type { OrchestratorEvent } from "./events.js";
import { OrchestratorTimers } from "./timers.js";

function clock() {
	let now = 0;
	const timers: { at: number; run: () => void; live: boolean }[] = [];
	return {
		now: () => now,
		setTimer: (ms: number, run: () => void) => {
			const timer = { at: now + ms, run, live: true };
			timers.push(timer);
			return {
				cancel: () => {
					timer.live = false;
				},
			};
		},
		advance(ms: number) {
			const until = now + ms;
			for (;;) {
				const next = timers
					.filter((one) => one.live && one.at <= until)
					.sort((a, b) => a.at - b.at)[0];
				if (next === undefined) break;
				next.live = false;
				now = next.at;
				next.run();
			}
			now = until;
		},
	};
}

function world(defaults: OrchestratorConfig["timers"][number][]) {
	const time = clock();
	const fired: OrchestratorEvent[] = [];
	const timers = new OrchestratorTimers({
		defaults: () => defaults,
		dispatch: (event) => fired.push(event),
		now: time.now,
		setTimer: time.setTimer,
	});
	timers.sync();
	return { time, fired, timers, defaults };
}

describe("the orchestrator's timers", () => {
	it("fire timer.elapsed with their name, from the settings", () => {
		const { time, fired, timers } = world([{ name: "tick", interval: "1m" }]);
		expect(timers.list()).toEqual([
			{ name: "tick", interval: "1m", source: "settings", nextAt: 60_000 },
		]);
		time.advance(150_000);
		expect(fired).toEqual([
			{
				type: "timer.elapsed",
				name: "tick",
				interval: "1m",
				source: "settings",
			},
			{
				type: "timer.elapsed",
				name: "tick",
				interval: "1m",
				source: "settings",
			},
		]);
	});

	it("follow the settings for the ones nobody set", () => {
		const { timers, defaults } = world([{ name: "tick", interval: "1m" }]);
		defaults.splice(0, 1, { name: "tick", interval: "2m" });
		defaults.push({ name: "sweep", interval: "1h" });
		timers.sync();
		expect(timers.list().map((one) => [one.name, one.interval])).toEqual([
			["sweep", "1h"],
			["tick", "2m"],
		]);
	});

	it("are sent each on time, alone, even mid-turn and in saving", () => {
		const time = clock();
		const sent: string[] = [];
		const dispatcher = dispatcherIn({
			mode: "saving",
			orchestrator: () => anAgentId("orch"),
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				events: ["*"],
			}),
			deliver: (_agent, text) => {
				sent.push(text);
				return {};
			},
		});
		const timers = new OrchestratorTimers({
			defaults: () => [
				{ name: "slack", interval: "1m" },
				{ name: "thread", interval: "2m" },
			],
			dispatch: (event) => dispatcher.dispatch(event),
			now: time.now,
			setTimer: time.setTimer,
		});
		timers.sync();
		time.advance(120_000);
		// Each says what it is: the person's, or one the orchestrator set.
		expect([...sent].map((one) => one.split(" — ")[0]).sort()).toEqual([
			"[timer.elapsed] slack",
			"[timer.elapsed] slack",
			"[timer.elapsed] thread",
		]);
		expect(
			sent.find((one) => one.startsWith("[timer.elapsed] thread")),
		).toContain(
			"タイマー「thread」の時刻です。このタイマーで決めておいた仕事をしてください。",
		);
	});

	it("are off while off: each firing is dropped, logged, nothing is sent on turning on, and the next goes on schedule", () => {
		const time = clock();
		const sent: string[] = [];
		const dispatcher = dispatcherIn({
			mode: "off",
			orchestrator: () => anAgentId("orch"),
			settings: () => ({
				event_prompt: "{EVENT}",
				init_prompt: undefined,
				events: ["timer.*"],
			}),
			deliver: (_agent, text) => {
				sent.push(text);
				return {};
			},
		});
		const timers = new OrchestratorTimers({
			defaults: () => [
				{ name: "slack", interval: "1m" },
				{ name: "thread", interval: "2m" },
			],
			dispatch: (event) => dispatcher.dispatch(event),
			now: time.now,
			setTimer: time.setTimer,
		});
		timers.sync();
		time.advance(150_000);
		expect(
			dispatcher.recent(10).map((entry) => [entry.fate, entry.reason]),
		).toEqual([
			["dropped", "off"],
			["dropped", "off"],
			["dropped", "off"],
		]);
		dispatcher.setMode("full");
		expect(sent).toEqual([]);
		// Still armed, on its schedule: the next minute, not at once.
		expect(timers.list().find((one) => one.name === "slack")?.nextAt).toBe(
			180_000,
		);
		time.advance(29_000);
		expect(sent).toEqual([]);
		time.advance(1_000);
		expect(sent.map((one) => one.split(" — ")[0])).toEqual([
			"[timer.elapsed] slack",
		]);
	});
});
