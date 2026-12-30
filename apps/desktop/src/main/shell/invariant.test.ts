import { anOperationId } from "../../model/ids.testKit.js";
import { hushed } from "../../model/console.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InvariantViolation } from "../../model/invariant.js";
import { StaleCompletion } from "../../model/intents.js";
import { namedFailureAt } from "../../model/failure.js";
import { crash, isInvariantViolation } from "./invariant.js";

describe("what counts as DevHub's own bug", () => {
	it("is a stated invariant and nothing else", () => {
		expect(isInvariantViolation(new InvariantViolation("wiring"))).toBe(true);
		expect(isInvariantViolation(new Error("tmux would not answer"))).toBe(
			false,
		);
		// A refusal DevHub names for the person, and a completion that something
		// newer settled first.
		expect(isInvariantViolation(namedFailureAt("workspace_closing"))).toBe(
			false,
		);
		expect(
			isInvariantViolation(
				new StaleCompletion(
					anOperationId("00000000-0000-4000-8000-000000000001"),
				),
			),
		).toBe(false);
		expect(isInvariantViolation(undefined)).toBe(false);
	});
});

describe("crashing on one", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("throws where nothing in DevHub can catch it", () => {
		vi.useFakeTimers();
		hushed("error");
		const violation = new InvariantViolation("the adapter was not wired");

		expect(() => {
			crash(violation);
		}).not.toThrow();

		// Out of a timer, as an `uncaughtException`.
		expect(() => {
			vi.runAllTimers();
		}).toThrow(violation);
	});

	it("says what broke, with the stack, before it goes", () => {
		vi.useFakeTimers();
		const logged = hushed("error");

		crash(new InvariantViolation("an operation nobody started was completed"));

		expect(logged).toHaveBeenCalledTimes(1);
		expect(String(logged.mock.calls[0]?.[1])).toContain(
			"an operation nobody started was completed",
		);
		expect(() => {
			vi.runAllTimers();
		}).toThrow();
	});
});
