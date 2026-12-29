/** What a listing of a CLI's earlier sessions knows of them (`sessionListing.ts`). */

import { aSessionId } from "../../model/ids.testKit.js";
import type { KnownSession } from "../../model/pastSession.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentId, sessionId, type SessionId } from "../../model/ids.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { freshState } from "../../model/stateRecord.js";
import { LocalRuntime } from "../runtime/local.js";
import { sessionListing } from "./sessionListing.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-446655440001");

let directory: string;
beforeEach(() => {
	directory = makeScratchDir("session-listing");
});
afterEach(() => {
	removeScratchDir(directory);
});

it("goes by what is kept of each session, and by nothing for one nothing is kept of", async () => {
	const known = new Map<SessionId, KnownSession>([
		[aSessionId("session-2"), { name: "Claude 2", liveAgentId: AGENT }],
		[aSessionId("session-3"), { name: "review", meta: { role: "x" } }],
	]);
	const listing = sessionListing({
		saved: () => ({ current: freshState() }),
		sessionMeta: () => ({ known: () => known }),
		gitCommand: async (runtime) => ({ runtime, git: "git" }),
	});
	const listed = await listing(new LocalRuntime(), directory, "claude");
	const ids = ["session-2", "session-3", "session-4"].map(sessionId);
	expect(ids.map((id) => listed.known!(id))).toEqual([
		known.get(aSessionId("session-2")),
		known.get(aSessionId("session-3")),
		undefined,
	]);
});
