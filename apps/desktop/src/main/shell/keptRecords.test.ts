/**
 * `held` is of an Agent a start held for a key it could not move
 * (`heldSnapshot`).
 */

import { anAgentId } from "../../model/ids.testKit.js";
import { heldAgentIds } from "../../model/snapshotKeys.js";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { codex, addRunningAgent } from "../../model/agents.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { KeptRecords } from "./keptRecords.js";
import { quietNotices } from "./notices.testKit.js";
import { stateFromSnapshot } from "../../model/state.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

it("counts an Agent the state holds among those it keeps the records of, and only there", () => {
	const there = anAgentId("550e8400-e29b-41d4-a716-446655440001");
	const held = anAgentId("550e8400-e29b-41d4-a716-446655440002");
	const model = scratchModel();
	const workspace = localWorkspace("/dev/project");
	model.addWorkspace(workspace);
	addRunningAgent(model, workspace.id, there, codex);
	const state = stateFromSnapshot(model.snapshot());
	const record = state.workspaces[0]!.agents[0]!;
	state.workspaces[0]!.agents.push({
		...record,
		agent_id: held,
		profile_env: { OPENAI_API_KEY: "value-for-tests-only" },
	});
	const gone = anAgentId("550e8400-e29b-41d4-a716-446655440003");
	const stateFolder = makeTempDir("devhub-kept-");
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
	const pictures = join(stateFolder, "agent-pictures");
	for (const id of [there, held, gone]) {
		mkdirSync(join(pictures, id), { recursive: true });
		writeFileSync(join(pictures, id, "page.png"), "");
	}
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
	expect(kept.heldMessages.ids()).toEqual([there, held]);
	expect(readdirSync(pictures).toSorted()).toEqual([there, held]);
	state.workspaces[0]!.agents.pop();
	kept.follow();
	expect(kept.heldMessages.ids()).toEqual([there]);
	expect(readdirSync(pictures)).toEqual([there]);
	expect(readFileSync(file, "utf8")).not.toContain(held);
});
