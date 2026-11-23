/**
 * The OpenCode manifest against screens captured from `opencode` 1.19.6
 * (`opencodeScreens.fixture.ts`).
 */

import { describe, expect, it } from "vitest";
import { OPENCODE } from "./manifests.js";
import {
	OPENCODE_IDLE_AFTER_TURN,
	OPENCODE_IDLE_HOME,
	OPENCODE_PERMISSION,
	OPENCODE_WORKING,
	type OpenCodeScreen,
} from "./opencodeScreens.fixture.js";
import { read } from "./rules.js";

function reading(screen: OpenCodeScreen) {
	return read(OPENCODE, { ...screen, oscProgress: "" });
}

describe("the OpenCode manifest", () => {
	it.each([
		["a fresh session", OPENCODE_IDLE_HOME],
		["a finished turn", OPENCODE_IDLE_AFTER_TURN],
	])("says idle for %s", (_label, screen) => {
		const result = reading(screen);
		expect(result.state).toBe("idle");
		expect(result.visibleIdle).toBe(true);
	});

	it("says working while a turn runs", () => {
		const result = reading(OPENCODE_WORKING);
		expect(result.state).toBe("working");
		expect(result.matchedRuleId).toBe("interrupt_footer_working");
	});

	it("says blocked on a permission card", () => {
		const result = reading(OPENCODE_PERMISSION);
		expect(result.state).toBe("blocked");
		expect(result.visibleBlocker).toBe(true);
	});

	it("is not idle with a draft in the prompt box", () => {
		// Constructed from the finished turn: the box's input line typed into.
		const lines = OPENCODE_IDLE_AFTER_TURN.screen.split("\n");
		const border = lines.findIndex((line) => line.includes("╹▀"));
		const input = border - 3;
		lines[input] = `${lines[input]}  half a sentence`;
		const result = reading({
			...OPENCODE_IDLE_AFTER_TURN,
			screen: lines.join("\n"),
		});
		expect(result.state).not.toBe("idle");
	});

	it("reads a blank screen (the CLI starting) as unknown", () => {
		expect(reading({ oscTitle: "", screen: "\n\n\n" }).state).toBe("unknown");
	});
});
