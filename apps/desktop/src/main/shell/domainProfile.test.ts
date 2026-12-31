import { defaultConfig } from "../../model/config.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { describe, expect, it } from "vitest";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { agentProfilesWire } from "./snapshotWire.js";
import { toDomainProfile } from "./domainProfile.js";

function profile(kind: ConfiguredAgentProfile["kind"]): ConfiguredAgentProfile {
	return aConfiguredAgentProfile({
		id: anAgentProfileId(kind),
		display_name: kind,
		kind,
		command: kind,
	});
}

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
			const row = agentProfilesWire([domain], defaultConfig().agents)
				.profiles[0]!.presentation;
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
