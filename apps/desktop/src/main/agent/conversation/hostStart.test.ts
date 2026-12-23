import { describe, expect, it } from "vitest";

import { AgentProfile } from "../../../model/agentProfile.js";
import { agentProfileId } from "../../../model/ids.js";
import { startsAnotherHost, type HostStart } from "./hostStart.js";

const profile = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"/bin/sh",
);

describe("startsAnotherHost", () => {
	const started: HostStart = { profile, account: "a" };

	it("starts the CLI in place in a host this DevHub started as it is now", () => {
		expect(startsAnotherHost(started, { profile, account: "a" })).toBe(false);
	});

	it("needs a host of its own after a switch of profile or account", () => {
		const other = AgentProfile.create(
			agentProfileId("claude-other"),
			"Claude (other)",
			"claude",
			"/bin/sh",
		);
		expect(startsAnotherHost(started, { profile: other, account: "a" })).toBe(
			true,
		);
		expect(startsAnotherHost(started, { profile, account: "b" })).toBe(true);
	});

	// A host an earlier DevHub started runs in that DevHub's
	// environment (its PATH), which a restart, `/resume` or wake in place
	// would hand on to the CLI after DevHub was started again to fix it.
	it("needs a host of its own for a host this DevHub did not start", () => {
		expect(startsAnotherHost(undefined, { profile, account: "a" })).toBe(true);
		expect(startsAnotherHost(undefined, { profile, account: undefined })).toBe(
			true,
		);
	});
});
