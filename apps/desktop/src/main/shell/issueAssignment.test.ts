/**
 * The decisions an Issue assignment makes on its own, the same from every door:
 * the Assign Issue sheet and the Sidebar's button (both the agent picker's
 * row), `agent new`, and `devhub --tell issue assign`.
 */

import { describe, expect, it } from "vitest";
import {
	defaultConfig,
	type ConfiguredAgentProfile,
} from "../../model/config.js";
import { agentProfilesWire } from "../../model/wire.js";
import { DEFAULT_ACTION_ID } from "../../model/agentActions.js";
import { issuePromptReview, toDomainProfile } from "./issueAssignment.js";

function profile(kind: ConfiguredAgentProfile["kind"]): ConfiguredAgentProfile {
	return {
		id: kind,
		display_name: kind,
		kind,
		command: kind,
		args: [],
		env: {},
	};
}

// statiolake/project-items#337: nothing chooses; the kind decides.
describe("GUI or terminal, in the window", () => {
	const cases = [
		profile("claude"),
		profile("codex"),
		profile("cursor"),
		profile("opencode"),
		profile("custom"),
	];

	it("is the agent picker's row and New Agent's launch alike, for every profile", () => {
		for (const configured of cases) {
			const domain = toDomainProfile(configured);
			// The row Assign Issue (sheet and Sidebar button) chooses from.
			const row = agentProfilesWire([domain], 1).profiles[0]!.presentation;
			expect({ id: configured.id, row }).toEqual({
				id: configured.id,
				row: domain.presentation,
			});
		}
	});

	it("is a GUI for every kind that has one, and a terminal for custom", () => {
		const mode = (configured: ConfiguredAgentProfile) =>
			toDomainProfile(configured).presentation;
		expect(mode(profile("claude"))).toBe("gui");
		expect(mode(profile("codex"))).toBe("gui");
		expect(mode(profile("cursor"))).toBe("gui");
		expect(mode(profile("opencode"))).toBe("gui");
		expect(mode(profile("custom"))).toBe("tui");
	});
});

describe("the first message of an Issue's agent", () => {
	const shipped = defaultConfig().agentActions.find(
		(action) => action.id === DEFAULT_ACTION_ID,
	)!;

	it("is reviewed only when the action asks and the window is the caller", () => {
		expect(issuePromptReview(shipped)).toBe(shipped.confirm_before_send);
		expect(issuePromptReview({ confirm_before_send: true })).toBe(true);
		expect(issuePromptReview({ confirm_before_send: false })).toBe(false);
		// `devhub --tell`: the command is the decision.
		expect(issuePromptReview(shipped, { review: false })).toBe(false);
	});
});
