import { describe, expect, it } from "vitest";
import { mismatchDetail, sessionMatches } from "./tmux.js";

describe("a same-named session that is not the one asked for", () => {
	const identity = {
		sessionName: "devhub-scratch",
		root: "/Users/me/deep/run",
		workspaceId: "global",
		context: "global",
		agentId: "none",
	};

	it("is still a conflict, and says which field and why", () => {
		const session = {
			...identity,
			name: identity.sessionName,
			root: "/Users/me/.tsh",
		};
		expect(sessionMatches(session, identity)).toBe(false);
		expect(mismatchDetail(session, identity)).toBe(
			"tmux session devhub-scratch is not DevHub's: its root is /Users/me/.tsh, not /Users/me/deep/run",
		);
	});

	it("matches the exact session", () => {
		expect(
			sessionMatches({ ...identity, name: identity.sessionName }, identity),
		).toBe(true);
	});
});
