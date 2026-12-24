/** What a listing of a CLI's earlier sessions knows of them (`sessionListing.ts`). */

import { afterEach, beforeEach, expect, it } from "vitest";
import { agentId, sessionId } from "../../model/ids.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { freshState } from "../../model/stateRecord.js";
import { LocalRuntime } from "../runtime/local.js";
import { sessionListing } from "./sessionListing.js";
import type { KnownSession } from "./sessionMetaKeeper.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-446655440001");

let directory: string;
beforeEach(() => {
	directory = makeScratchDir("session-listing");
});
afterEach(() => {
	removeScratchDir(directory);
});

it("goes by what is kept of each session, and by nothing for one nothing is kept of", async () => {
	const known = new Map<string, KnownSession>([
		["session-2", { name: "Claude 2", liveAgentId: AGENT }],
		["session-3", { name: "review", meta: { role: "x" } }],
	]);
	const listing = sessionListing({
		saved: () => ({ current: freshState() }),
		sessionMeta: () => ({ known: () => known }),
		gitCommand: async (runtime) => ({ runtime, git: "git" }),
	});
	const { nameOf, metaOf } = await listing(
		new LocalRuntime(),
		directory,
		"claude",
	);
	const ids = ["session-2", "session-3", "session-4"].map(sessionId);
	expect(ids.map((id) => nameOf!(id))).toEqual([
		"Claude 2",
		"review",
		undefined,
	]);
	expect(ids.map((id) => metaOf!(id))).toEqual([
		known.get("session-2"),
		known.get("session-3"),
		undefined,
	]);
});
