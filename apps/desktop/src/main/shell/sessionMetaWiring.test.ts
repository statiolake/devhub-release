/**
 * The metadata of the CLI sessions put together (`sessionMetaWiring.ts`): from
 * its file beside `state.json`, over the parts that know the Agents. What is
 * kept and when is `sessionMetaKeeper.test.ts`'s.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { agentId, sessionId } from "../../model/ids.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { toDomainProfile } from "./domainProfile.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { wireSessionMeta } from "./sessionMetaWiring.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");

let stateFolder: string;
beforeEach(() => {
	stateFolder = makeScratchDir("session-meta-wiring");
});
afterEach(() => {
	removeScratchDir(stateFolder);
});

function world() {
	const model = scratchModel();
	const profile = {
		id: "claude",
		display_name: "Claude",
		kind: "claude",
		command: "claude",
		args: [],
		env: {},
	} as const;
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile(profile),
	);
	const said: BoardNotice[] = [];
	const restoreSessionMeta = vi.fn();
	const keeper = wireSessionMeta({
		stateFolder,
		model: () => model,
		openSessions: { now: async () => sessionId("session-1") },
		names: { restoreSessionMeta },
		profiles: { configured: () => profile },
		notices: noticesInto(said),
	});
	return { model, said, restoreSessionMeta, keeper };
}

describe("the metadata of the sessions", () => {
	it("is read again by the next DevHub, for the Agents open then", () => {
		const { model, said, keeper } = world();
		model.setAgentMeta(AGENT, "role", "reviewer");
		keeper.closed(model.agent(AGENT)!, sessionId("session-1"));
		expect(said).toEqual([]);
		const next = world();
		expect(
			next.keeper.index.of("claude", sessionId("session-1"))?.meta,
		).toEqual({
			role: "reviewer",
		});
		expect(next.said).toEqual([]);
	});

	it("starts empty, and is said, when its file would not read", () => {
		writeFileSync(join(stateFolder, "session-meta.json"), "{");
		const { said, keeper } = world();
		expect(keeper.index.records).toEqual([]);
		expect(said).toHaveLength(1);
	});
});
