import { describe, expect, it } from "vitest";
import { anAgentId } from "../../model/ids.testKit.js";
import type { RunningWork } from "../../model/runningWork.js";
import {
	BACKGROUND_WAIT_MS,
	NO_BACKGROUND_WAIT,
	SessionWork,
	stoppedMessage,
} from "./backgroundWait.js";
import { charterFor } from "./orchestratorCharter.js";
import { forkMessage } from "./forkDelivery.js";

const W = BACKGROUND_WAIT_MS;
const shell: RunningWork = { id: "t1", where: "background", title: "npm test" };
const call: RunningWork = { id: "c1", where: "foreground", title: "sleep 300" };
const nothing = { stop: [], report: [] };

describe("SessionWork", () => {
	it("stops what has run its time, and reports it once if it runs on", () => {
		const one = new SessionWork();
		expect(one.observe([shell], 0)).toEqual(nothing);
		expect(one.observe([shell], W - 1)).toEqual(nothing);
		expect(one.stands).toBe(false);
		expect(one.observe([shell], W)).toEqual({ stop: [shell], report: [] });
		expect(one.stands).toBe(true);
		expect(one.observe([shell], 2 * W - 1)).toEqual(nothing);
		expect(one.observe([shell], 2 * W)).toEqual({ stop: [], report: [shell] });
		expect(one.observe([shell], 9 * W)).toEqual(nothing);
	});

	it("counts each piece of work by itself", () => {
		const one = new SessionWork();
		one.observe([call], 0);
		expect(one.observe([shell], W)).toEqual(nothing);
		one.observe([shell, call], W + 1);
		expect(one.observe([shell, call], 2 * W)).toEqual({
			stop: [shell],
			report: [],
		});
	});

	it("stands no more once what it stopped is gone", () => {
		const one = new SessionWork();
		one.observe([call], 0);
		one.observe([call], W);
		one.observe([], W + 1);
		expect(one.stands).toBe(false);
	});
});

describe("the rule", () => {
	it("is in the charter alone: a fork inherits it, its message repeats nothing", () => {
		const delivery = { texts: ["x"], events: [] };
		expect(charterFor("fork", "devhub")).toContain(NO_BACKGROUND_WAIT);
		expect(forkMessage(delivery, anAgentId("o"))).not.toContain(
			NO_BACKGROUND_WAIT,
		);
	});

	it("says what was stopped, why, and what to do instead", () => {
		const text = stoppedMessage([shell, call]);
		expect(text).toContain("バックグラウンドの処理「npm test」");
		expect(text).toContain("フォアグラウンドの処理「sleep 300」");
		expect(text).toContain("後ろのイベントが処理されずに溜まる");
		expect(text).toContain("別のタスクとして起票");
	});
});
