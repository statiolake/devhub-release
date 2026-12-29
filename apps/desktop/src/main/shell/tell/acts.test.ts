/** What a command line does to an open Agent or Workspace (`tell/acts.ts`). */

import { anAgentId } from "../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../../model/config.js";
import { agentId } from "../../../model/ids.js";
import type { UserIntent } from "../../../model/intents.js";
import { addRunningAgent } from "../../../model/agents.testKit.js";
import { scratchModel } from "../../../model/workspaces.testKit.js";
import { toDomainProfile } from "../domainProfile.js";
import { tellActs } from "./acts.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a1");

function world() {
	const model = scratchModel();
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile(defaultConfig().agent_profiles[0]!),
	);
	const did: (UserIntent | "front")[] = [];
	const acts = tellActs({
		model: () => model,
		repositoryStatus: () => ({
			of: () => undefined,
			looked: () => Promise.resolve(),
			checkoutLooked: () => Promise.resolve(),
		}),
		closing: () => ({
			inspection: () => Promise.reject(new Error("asked before the refusal")),
		}),
		dispatch: (intent) => {
			did.push(intent);
			return Promise.resolve({ kind: "updated", snapshot: model.snapshot() });
		},
		bringToFront: () => did.push("front"),
	});
	return { acts, did };
}

describe("a command line's acts", () => {
	it("go to a place as somebody who chose it, and bring DevHub to the front after", async () => {
		const { acts, did } = world();
		await acts.focusAgent(AGENT);
		await acts.focusOrchestrator();
		expect(did).toEqual([
			expect.objectContaining({
				type: "select_context",
				context: { kind: "agent", agentId: AGENT },
				reason: "explicit",
			}),
			"front",
			expect.objectContaining({
				type: "select_context",
				context: { kind: "orchestrator" },
				reason: "explicit",
			}),
			"front",
		]);
	});

	it("take a pair of an Agent's away when it is given no value", async () => {
		const { acts, did } = world();
		await acts.setAgentMeta(AGENT, "role", "review");
		await acts.setAgentMeta(AGENT, "role", undefined);
		expect(did).toEqual([
			{ type: "set_agent_meta", agentId: AGENT, key: "role", value: "review" },
			{ type: "set_agent_meta", agentId: AGENT, key: "role" },
		]);
	});

	it("stop and restart nobody who is not open", async () => {
		const { acts, did } = world();
		const gone = anAgentId("550e8400-e29b-41d4-a716-4466554400ff");
		await expect(acts.closeAgent(gone)).rejects.toThrow(
			`エージェント ${gone} はもう開いていません`,
		);
		await expect(acts.restartAgent(gone)).rejects.toThrow(
			`エージェント ${gone} はもう開いていません`,
		);
		expect(did).toEqual([]);
	});
});
