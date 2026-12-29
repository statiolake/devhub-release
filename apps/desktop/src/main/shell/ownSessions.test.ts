/**
 * DevHub's own sessions as the Agents they are (`ownSessions.ts`): one is its
 * call's while that holds it, and closed once no call does.
 */

import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { agentId } from "../../model/ids.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { OWN_SESSION_REAP_MS } from "../orchestrator/ownSessions.js";
import { toDomainProfile } from "./domainProfile.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { OwnSessions } from "./ownSessions.js";

const OWN = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const THEIRS = agentId("550e8400-e29b-41d4-a716-4466554400a1");
const profile = toDomainProfile(
	aConfiguredAgentProfile({
		id: anAgentProfileId("claude"),
		display_name: "Claude",
		kind: "claude",
		command: "claude",
	}),
);

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** A `quick_text` session beside an Agent of the person's. */
function world(stops: () => Promise<unknown> = () => Promise.resolve()) {
	const model = scratchModel();
	const home = model.scratchWorkspaceId;
	addRunningAgent(model, home, THEIRS, profile);
	addRunningAgent(
		model,
		home,
		OWN,
		profile,
		undefined,
		undefined,
		undefined,
		ownSessionMeta("quick_text", undefined),
	);
	const stopped: string[] = [];
	const said: BoardNotice[] = [];
	const forget = vi.fn();
	const sessions = new OwnSessions({
		model: () => model,
		closeAgent: async (agentId) => {
			stopped.push(agentId);
			await stops();
			return { busy: false, retried: false };
		},
		notices: noticesInto(said),
		forget,
	});
	return { sessions, stopped, said, forget };
}
const settled = () => vi.advanceTimersByTimeAsync(0);

describe("a session of DevHub's own", () => {
	it("that the last run left is closed at the start, and no Agent of the person's", async () => {
		const { sessions, stopped, forget } = world();
		sessions.start();
		await settled();
		expect(stopped).toEqual([OWN]);
		expect(forget).toHaveBeenCalledExactlyOnceWith(OWN);
		sessions.stop();
	});

	it("is left alone while its call holds it, and closed by that call", async () => {
		const { sessions, stopped } = world();
		sessions.hold(OWN);
		sessions.start();
		await vi.advanceTimersByTimeAsync(OWN_SESSION_REAP_MS);
		expect(stopped).toEqual([]);
		sessions.close(OWN);
		await settled();
		expect(stopped).toEqual([OWN]);
		sessions.stop();
	});

	it("that did not close is tried again each pass, and said once for one cause", async () => {
		const { sessions, stopped, said, forget } = world(() =>
			Promise.reject(new Error("the machine does not answer")),
		);
		sessions.start();
		await settled();
		await vi.advanceTimersByTimeAsync(OWN_SESSION_REAP_MS);
		expect(stopped).toEqual([OWN, OWN]);
		expect(said).toHaveLength(1);
		expect(forget).not.toHaveBeenCalled();

		sessions.stop();
		await vi.advanceTimersByTimeAsync(OWN_SESSION_REAP_MS);
		expect(stopped).toHaveLength(2);
	});

	it("that is gone already is only forgotten", () => {
		const { sessions, stopped, forget } = world();
		const gone = anAgentId("550e8400-e29b-41d4-a716-4466554400a9");
		sessions.close(gone);
		expect(stopped).toEqual([]);
		expect(forget).toHaveBeenCalledExactlyOnceWith(gone);
	});
});
