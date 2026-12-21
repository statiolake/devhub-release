/**
 * Claude Code's goal (`/goal <condition>`), as its stream reports it
 * (`active_goal`, the Agent SDK's `SDKActiveGoalMessage`).
 */

import { describe, expect, it } from "vitest";
import { decodeReceived } from "./decode.js";

describe("active_goal", () => {
	it("is the condition, the checks that found it unmet and the last reason", () => {
		expect(
			decodeReceived(
				JSON.stringify({
					type: "active_goal",
					value: {
						condition: "every test passes",
						iterations: 2,
						set_at: 1,
						tokens_at_start: 10,
						last_reason: "two tests fail",
					},
					uuid: "u1",
					session_id: "s1",
				}),
				"2.1.353",
			),
		).toEqual({
			type: "goal",
			goal: {
				objective: "every test passes",
				status: "active",
				tokensUsed: undefined,
				tokenBudget: undefined,
				timeUsedSeconds: undefined,
				checks: 2,
				lastReason: "two tests fail",
			},
		});
	});

	it("is none once cleared or met", () => {
		expect(
			decodeReceived(
				JSON.stringify({
					type: "active_goal",
					value: null,
					uuid: "u2",
					session_id: "s1",
				}),
				"2.1.353",
			),
		).toEqual({ type: "goal", goal: undefined });
	});
});
