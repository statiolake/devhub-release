/**
 * What is kept of an Agent a start held for a key it could not move
 * (`heldSnapshot`): its draft and its waiting messages stay while its record
 * is in the state, though the model does not have it.
 */

import { heldAgentIds } from "../../model/snapshotKeys.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId } from "../../model/ids.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { KeptRecords } from "./keptRecords.js";
import { quietNotices } from "./notices.testKit.js";
import { stateFromSnapshot } from "../../model/state.testKit.js";

const CODEX = AgentProfile.create(
	agentProfileId("codex"),
	"Codex",
	"codex",
	"codex",
);

it("counts an Agent the state holds among those it keeps the records of, and only there", () => {
	const there = agentId("550e8400-e29b-41d4-a716-446655440001");
	const held = agentId("550e8400-e29b-41d4-a716-446655440002");
	const model = scratchModel();
	const workspace = localWorkspace("/dev/project");
	model.addWorkspace(workspace);
	addRunningAgent(model, workspace.id, there, CODEX);
	const state = stateFromSnapshot(model.snapshot());
	const record = state.workspaces[0]!.agents[0]!;
	state.workspaces[0]!.agents.push({
		...record,
		agent_id: held,
		profile_env: { OPENAI_API_KEY: "value-for-tests-only" },
	});
	const gone = agentId("550e8400-e29b-41d4-a716-446655440003");
	const stateFolder = mkdtempSync(join(tmpdir(), "devhub-kept-"));
	onTestFinished(() => {
		rmSync(stateFolder, { recursive: true, force: true });
	});
	const file = join(stateFolder, "held-messages.json");
	const waiting = [{ id: "held:1", text: "go on", images: [] }];
	writeFileSync(
		file,
		JSON.stringify({
			version: 1,
			held: { [there]: waiting, [held]: waiting, [gone]: waiting },
		}),
	);
	const kept = new KeptRecords({
		stateFolder,
		stateWhole: true,
		heldAgents: () => heldAgentIds(state),
		model: () => model,
		sessionOf: () => undefined,
		notices: quietNotices(),
	});
	expect([there, held, gone].map((id) => kept.agentIds().has(id))).toEqual([
		true,
		true,
		false,
	]);
	expect(kept.heldMessages.agents()).toEqual([there, held]);
	state.workspaces[0]!.agents.pop();
	kept.follow();
	expect(kept.heldMessages.agents()).toEqual([there]);
	expect(readFileSync(file, "utf8")).not.toContain(held);
});
