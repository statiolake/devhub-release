/**
 * How GitHub stands (`githubStatus.ts`): told when a request moved it, once a
 * second at most, and never when it says what it said.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORCHESTRATOR_BOARD_CALLS } from "../../ipc/orchestratorBoard.js";
import { bothRead } from "../../model/refusal.js";
import type { GitHubItemSource } from "../orchestrator/githubItems.js";
import {
	noteGitHubCall,
	onGitHubCallEnded,
	resetGitHubBudgets,
} from "./githubHttp.js";
import { GitHubStatus } from "./githubStatus.js";
import { heardOf } from "../pageStates.testKit.js";

type Items = ReturnType<GitHubItemSource["state"]>;

const POLLING: Items = {
	mode: "active",
	running: true,
	lastAt: 10,
	lastOutcome: "ok",
	nextAt: 20,
	projects: [{ ref: "acme/7", title: "Widgets" }],
	assigned: 3,
};

function world(items: Items = POLLING) {
	const now = { items };
	const status = new GitHubStatus({ state: () => now.items });
	const told = heardOf(ORCHESTRATOR_BOARD_CALLS.onGitHubStatus, () =>
		status.wire(),
	);
	return { now, told, status };
}

describe("how GitHub stands", () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: 5_000 });
		resetGitHubBudgets();
	});
	afterEach(() => {
		onGitHubCallEnded(undefined);
		vi.useRealTimers();
	});

	it("says the polling and each API's requests, and nothing nobody picked", () => {
		noteGitHubCall("rest");
		expect(world().status.wire()).toEqual({
			state: "active",
			lastAt: 10,
			lastOutcome: "ok",
			nextAt: 20,
			boards: [{ ref: "acme/7", title: "Widgets" }],
			assigned: 3,
			apis: {
				rest: { lastAt: 5_000, lastOkAt: 5_000, rates: [] },
				graphql: { rates: [] },
			},
		});
	});

	it("says no next poll while nothing is polled", () => {
		const { status } = world({ ...POLLING, mode: "idle", running: false });
		expect(status.wire()).toMatchObject({ state: "idle" });
		expect(status.wire()).not.toHaveProperty("nextAt");
	});

	it("is told again only when it says something else", () => {
		const { now, told, status } = world();
		status.publish();
		status.publish();
		expect(told()).toHaveLength(1);
		now.items = { ...POLLING, assigned: 4 };
		status.publish();
		expect(told().map((one) => one.assigned)).toEqual([3, 4]);
	});

	it("is told within a second of a request that ended, read or not, once for all of them", () => {
		const { told, status } = world();
		onGitHubCallEnded(() => {
			status.publishSoon();
		});
		expect(told()).toHaveLength(1);
		noteGitHubCall("rest");
		noteGitHubCall("graphql", {
			reason: bothRead("HTTP 502"),
			rateLimited: false,
		});
		expect(told()).toHaveLength(1);
		vi.advanceTimersByTime(1_000);
		expect(told()).toHaveLength(2);
		expect(told()[1]?.apis).toMatchObject({
			rest: { lastOkAt: 5_000 },
			graphql: { lastFailure: { reason: bothRead("HTTP 502") } },
		});
		noteGitHubCall("rest");
		vi.advanceTimersByTime(1_000);
		expect(told()).toHaveLength(3);
	});

	it("is told no more once stopped", () => {
		const { told, status } = world();
		status.publishSoon();
		status.stop();
		vi.advanceTimersByTime(1_000);
		expect(told()).toHaveLength(1);
	});
});
