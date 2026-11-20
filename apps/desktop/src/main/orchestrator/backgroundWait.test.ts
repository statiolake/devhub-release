import { describe, expect, it } from "vitest";
import {
	BACKGROUND_WAIT_MS,
	BackgroundWaitWatch,
	NO_BACKGROUND_WAIT,
	nudgeMessage,
} from "./backgroundWait.js";
import { ORCHESTRATOR_CHARTER } from "./orchestratorCharter.js";
import { forkMessage, scratchMessage } from "./forks.js";
import { reviewMessage } from "./reviews.js";

const S = "a1";
const bg = [{ id: S, status: "background" }];

describe("BackgroundWaitWatch", () => {
	it("nudges once a session has waited on its background work for 60s", () => {
		const watch = new BackgroundWaitWatch();
		expect(watch.observe(bg, 0)).toEqual([]);
		expect(watch.nextAt()).toBe(BACKGROUND_WAIT_MS);
		expect(watch.observe(bg, BACKGROUND_WAIT_MS - 1)).toEqual([]);
		expect(watch.observe(bg, BACKGROUND_WAIT_MS)).toEqual([
			{ kind: "nudge", id: S, since: 0 },
		]);
	});

	it("never fires for a session at work in the foreground", () => {
		const watch = new BackgroundWaitWatch();
		for (let at = 0; at <= 5 * BACKGROUND_WAIT_MS; at += 10_000)
			expect(watch.observe([{ id: S, status: "working" }], at)).toEqual([]);
		expect(watch.nextAt()).toBeUndefined();
	});

	it("starts the wait over when the session takes a turn before the nudge", () => {
		const watch = new BackgroundWaitWatch();
		watch.observe(bg, 0);
		watch.observe([{ id: S, status: "working" }], 50_000);
		watch.observe(bg, 55_000);
		expect(watch.observe(bg, BACKGROUND_WAIT_MS + 10_000)).toEqual([]);
		expect(watch.observe(bg, 55_000 + BACKGROUND_WAIT_MS)).toHaveLength(1);
	});

	it("nudges once per wait, then ends the pass 60s after the nudge", () => {
		const watch = new BackgroundWaitWatch();
		watch.observe(bg, 0);
		expect(watch.observe(bg, BACKGROUND_WAIT_MS)).toHaveLength(1);
		// It answers the nudge with a turn, and goes back to waiting.
		expect(
			watch.observe([{ id: S, status: "working" }], BACKGROUND_WAIT_MS + 5_000),
		).toEqual([]);
		expect(watch.observe(bg, BACKGROUND_WAIT_MS + 10_000)).toEqual([]);
		expect(watch.observe(bg, 2 * BACKGROUND_WAIT_MS - 1)).toEqual([]);
		expect(watch.observe(bg, 2 * BACKGROUND_WAIT_MS)).toEqual([
			{ kind: "end", id: S, since: 0 },
		]);
		expect(watch.observe(bg, 10 * BACKGROUND_WAIT_MS)).toEqual([]);
		expect(watch.nextAt()).toBeUndefined();
	});

	it("drops the wait once the background work is over", () => {
		const watch = new BackgroundWaitWatch();
		watch.observe(bg, 0);
		watch.observe(bg, BACKGROUND_WAIT_MS);
		watch.observe([{ id: S, status: "idle" }], BACKGROUND_WAIT_MS + 1);
		expect(watch.observe(bg, 2 * BACKGROUND_WAIT_MS)).toEqual([]);
		expect(watch.observe(bg, 3 * BACKGROUND_WAIT_MS)).toHaveLength(1);
	});
});

describe("the rule", () => {
	it("is in the charter, the handlers' messages and the reviewer's", () => {
		const delivery = { texts: ["x"], events: [] };
		expect(ORCHESTRATOR_CHARTER).toContain(NO_BACKGROUND_WAIT);
		expect(forkMessage(delivery, "o", [])).toContain(NO_BACKGROUND_WAIT);
		expect(scratchMessage(delivery, "o")).toContain(NO_BACKGROUND_WAIT);
		expect(reviewMessage([])).toContain(NO_BACKGROUND_WAIT);
		expect(nudgeMessage(60)).toContain("TaskStop");
	});
});
