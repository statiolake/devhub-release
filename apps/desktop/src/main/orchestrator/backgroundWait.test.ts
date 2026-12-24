import type { AgentStatus } from "../../model/agentStatus.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
	BACKGROUND_WAIT_MS,
	BackgroundWaitWatch,
	NO_BACKGROUND_WAIT,
	nudgeMessage,
	type WaitTold,
} from "./backgroundWait.js";
import { charterFor } from "./orchestratorCharter.js";
import { forkMessage } from "./forkDelivery.js";

const S = anAgentId("a1");

/** The watch, and what is kept of a wait told (`Ledger.waitFound`). */
function watching() {
	const watch = new BackgroundWaitWatch();
	let told: WaitTold | undefined;
	return {
		moments: () => watch.moments(),
		told: () => told,
		at: (now: number, status: AgentStatus = "background") => {
			const actions = watch.observe([{ id: S, status }], now, () => told);
			for (const one of actions)
				told =
					one.kind === "over"
						? undefined
						: told === undefined
							? { since: one.since, toldAt: now, reported: false }
							: { ...told, reported: true };
			return actions;
		},
	};
}

describe("BackgroundWaitWatch", () => {
	const W = BACKGROUND_WAIT_MS;
	const found = [{ kind: "found", id: S, since: 0 }];

	it("finds a session once it has waited on its background work for 60s", () => {
		const one = watching();
		expect(one.at(0)).toEqual([]);
		expect(one.moments()).toEqual([W]);
		expect(one.at(W - 1)).toEqual([]);
		expect(one.at(W)).toEqual(found);
		expect(one.moments()).toEqual([2 * W]);
	});

	it("never finds a session at work in the foreground", () => {
		const one = watching();
		for (let at = 0; at <= 5 * W; at += 10_000)
			expect(one.at(at, "working")).toEqual([]);
		expect(one.moments()).toEqual([]);
	});

	it("starts the wait over when the session takes a turn before it is told", () => {
		const one = watching();
		one.at(0);
		one.at(50_000, "working");
		one.at(55_000);
		expect(one.at(W + 10_000)).toEqual([]);
		expect(one.at(55_000 + W)).toHaveLength(1);
	});

	it("finds it a second time 60s after it was told, and no more in that wait", () => {
		const one = watching();
		one.at(0);
		expect(one.at(W)).toHaveLength(1);
		// It answers with a turn, and goes back to waiting.
		expect(one.at(W + 5_000, "working")).toEqual([]);
		expect(one.at(W + 10_000)).toEqual([]);
		expect(one.at(2 * W - 1)).toEqual([]);
		expect(one.at(2 * W)).toEqual(found);
		expect(one.at(10 * W)).toEqual([]);
		expect(one.moments()).toEqual([]);
	});

	it("says the wait is over once the background work is", () => {
		const one = watching();
		one.at(0);
		one.at(W);
		expect(one.at(W + 1, "idle")).toEqual([{ kind: "over", id: S }]);
		expect(one.at(2 * W)).toEqual([]);
		expect(one.at(3 * W)).toHaveLength(1);
	});

	it("leaves a wait as it was told while the session's status is not read yet", () => {
		const one = watching();
		one.at(0);
		one.at(W);
		expect(one.at(W + 1, "unknown")).toEqual([]);
		expect(one.told()).toBeDefined();
	});
});

describe("the rule", () => {
	it("is in the charter alone: a fork inherits it, its message repeats nothing", () => {
		const delivery = { texts: ["x"], events: [] };
		expect(charterFor("fork", "devhub")).toContain(NO_BACKGROUND_WAIT);
		expect(forkMessage(delivery, anAgentId("o"))).not.toContain(
			NO_BACKGROUND_WAIT,
		);
		expect(nudgeMessage(60)).toContain("待たずに");
		expect(nudgeMessage(60)).not.toMatch(/TaskStop|kill/u);
	});
});
