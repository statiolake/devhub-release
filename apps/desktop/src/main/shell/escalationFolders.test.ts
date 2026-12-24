/**
 * The files an escalation keeps (`escalationFolders.ts`), over real folders:
 * whose folder a body's paths are read in, and which folders a picture may
 * come from. How each reference is copied and pointed at its copy is
 * `orchestrator/escalationFiles.test.ts`'s and `attachments.test.ts`'s.
 */

import { escalationId } from "../../model/orchestrationIds.js";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId } from "../../model/ids.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { EscalationFileError } from "../orchestrator/escalationFiles.js";
import { EscalationFolders } from "./escalationFolders.js";

const claude = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a1");
/** A PNG, as its first bytes tell one. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An open Workspace's folder, the orchestrator's, one that is neither, and the user data. */
let project = "";
let orchestrator = "";
let elsewhere = "";
let userData = "";
beforeEach(() => {
	const base = makeTempDir("devhub-escalation-folders-");
	project = join(base, "project");
	orchestrator = join(base, "orchestrator");
	elsewhere = join(base, "elsewhere");
	userData = join(base, "userData");
	for (const folder of [project, orchestrator, elsewhere]) {
		mkdirSync(folder);
		writeFileSync(
			join(folder, "shot.png"),
			Buffer.concat([PNG, Buffer.from(folder)]),
		);
	}
});

function folders() {
	const model = scratchModel();
	const workspace = localWorkspace(project);
	model.addWorkspace(workspace);
	addRunningAgent(model, workspace.id, AGENT, claude);
	return new EscalationFolders({
		model: () => model,
		userDataPath: userData,
		orchestratorFolder: () => orchestrator,
	});
}

/** What escalation `id`'s folder holds: which folder each picture is from. */
function kept(id: number): readonly string[] {
	const folder = join(userData, "devhub", "escalations", String(id));
	return readdirSync(folder).map((name) =>
		readFileSync(join(folder, name)).subarray(PNG.length).toString("utf8"),
	);
}

describe("the pictures an escalation's body names", () => {
	it("are read in the folder of the Agent it is about, and pointed at the escalation's own copies", () => {
		const files = folders();
		const body = files.withFiles("![一覧](shot.png)", escalationId(7), [AGENT]);
		expect(body).toContain(join(userData, "devhub", "escalations", "7"));
		expect(kept(7)).toEqual([project]);
		expect(files.fileCount(escalationId(7))).toBe(1);
	});

	it("are read in the orchestrator's folder when it is about no Agent that is open", () => {
		folders().withFiles("![一覧](shot.png)", escalationId(8), [
			agentId("550e8400-e29b-41d4-a716-4466554400a2"),
		]);
		expect(kept(8)).toEqual([orchestrator]);
		const none = new EscalationFolders({
			model: () => scratchModel(),
			userDataPath: userData,
			orchestratorFolder: () => undefined,
		});
		expect(() =>
			none.withFiles("![一覧](shot.png)", escalationId(9), []),
		).toThrow(EscalationFileError);
	});

	it("are refused from a folder that is neither an open Workspace's nor the orchestrator's", () => {
		const files = folders();
		expect(() =>
			files.withFiles(`![x](${join(elsewhere, "shot.png")})`, escalationId(7), [
				AGENT,
			]),
		).toThrow(EscalationFileError);
		expect(files.fileCount(escalationId(7))).toBe(0);
	});

	it("are the ones a command attached, before a file of the same name in the folder", () => {
		const files = folders();
		files.withFiles(
			"![画面](shot.png)",
			escalationId(7),
			[AGENT],
			[{ name: "shot.png", bytes: PNG }],
		);
		expect(files.fileCount(escalationId(7))).toBe(1);
		expect(kept(7)).toEqual([""]);
	});
});
