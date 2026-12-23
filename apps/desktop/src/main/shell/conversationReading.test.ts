/**
 * A kept conversation is read from its host's files, whatever keeps programs
 * from being started: the login shell that has not answered, a folder nobody
 * has said is trusted. Only what starts its CLI again waits for those. The
 * wiring, the engine, the host link and its scripts are the real ones.
 */

import { workspaceFailure } from "../../model/failure.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { newPendingId } from "../../model/conversation.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	AGENTS_OFF,
	memoryRecords,
} from "../agent/conversation/limitResume.testKit.js";
import { agentStateDirectory } from "../agent/conversation/hostCommand.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import type { PtyServer } from "../pty/ptyServer.js";
import { LocalRuntime, SYSTEM_ENVIRONMENT } from "../runtime/local.js";
import { FolderTrustRefused } from "../trust/folderTrust.js";
import { wireAgents, type AgentWiringOptions } from "./agentWiring.js";

const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000e1");
const AGENT = agentId("00000000-0000-4000-8000-0000000000e2");
const TAG = "0123456789ab";

const never = <T>() => new Promise<T>(() => undefined);
const over: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const stop of over.splice(0).reverse()) await stop();
});

/** DevHub starts with an Agent whose host ended under the last one. */
async function kept(
	check: AgentWiringOptions["folderTrust"]["check"],
): Promise<ReturnType<typeof wireAgents>> {
	const home = await mkdtemp(join(tmpdir(), "devhub-reading-"));
	over.push(() => rm(home, { recursive: true, force: true }));
	const directory = agentStateDirectory(home, TAG, AGENT);
	await mkdir(directory, { recursive: true });
	const said = [
		{
			type: "system",
			subtype: "init",
			session_id: "s-1",
			cwd: "/srv/api",
			model: "claude-sonnet-5",
			permissionMode: "default",
			slash_commands: [],
			claude_code_version: "2.1.282",
		},
		{
			type: "assistant",
			message: {
				id: "msg_1",
				role: "assistant",
				content: [{ type: "text", text: "What was said before." }],
			},
			parent_tool_use_id: null,
			session_id: "s-1",
			uuid: "a1",
		},
		{
			type: "result",
			num_turns: 1,
			subtype: "success",
			is_error: false,
			duration_ms: 100,
			result: "What was said before.",
			session_id: "s-1",
		},
	];
	await writeFile(
		join(directory, "out"),
		said.map((line) => `${JSON.stringify(line)}\n`).join(""),
	);
	await writeFile(join(directory, "pid"), "999999999\n");
	await writeFile(join(directory, "exit"), "0\n");
	await writeFile(join(directory, "in.log"), "");
	await writeFile(join(directory, "err"), "");
	execFileSync("mkfifo", [join(directory, "in")]);
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
		),
	);
	addRunningAgent(
		model,
		WORKSPACE,
		AGENT,
		AgentProfile.create(
			agentProfileId("claude"),
			"Claude",
			"claude",
			"claude",
			[],
			new Map(),
		),
	);
	const engine = engineOn(
		() => new LocalRuntime(() => Promise.resolve(SYSTEM_ENVIRONMENT)),
	);
	over.push(() => engine.dispose());
	const machine = new LocalRuntime();
	machine.home = () => Promise.resolve(home);
	const agents = wireAgents({
		// tmux is a program too.
		ptys: () => never<PtyServer>(),
		model: () => model,
		machineOf: () => THIS_MACHINE,
		machineRuntime: () => machine,
		report: () => undefined,
		clientVersion: "0.0.0-test",
		profileTag: TAG,
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		engine,
		observed: () => undefined,
		folderTrust: { check },
	});
	over.push(() => agents.conversations.registry.close(AGENT));
	return agents;
}

describe("a kept conversation", { timeout: 20_000 }, () => {
	it("is read while nothing can be started yet", async () => {
		const { conversations } = await kept(() => never());
		await conversations.readBack(AGENT, 10_000);
		const { transcript } = await (
			await conversations.forPage(AGENT)
		).snapshot();
		expect(JSON.stringify(transcript.entries)).toContain(
			"What was said before.",
		);
	});

	it.each([
		[
			"its folder is not trusted",
			new FolderTrustRefused("not trusted", "フォルダーが信頼されていません。"),
			"フォルダーが信頼されていません。",
		],
		[
			"its folder has gone",
			workspaceFailure("フォルダが見つかりません。", "git: ENOENT"),
			"フォルダが見つかりません。",
		],
	])(
		"keeps what is said to it, saying why, when %s",
		async (_, failure, said) => {
			let asked = 0;
			const { conversations } = await kept(() => {
				asked += 1;
				return Promise.reject(failure);
			});
			await conversations.readBack(AGENT, 10_000);
			expect(asked).toBe(0);
			const conversation = await conversations.of(AGENT);
			await conversation.send({
				id: newPendingId(),
				text: "続けて",
				images: [],
			});
			await expect
				.poll(
					async () =>
						(await conversation.snapshot()).transcript.pending.map(
							({ state }) => state,
						),
					{ timeout: 5_000 },
				)
				.toEqual([
					{
						kind: "stands",
						failure: `眠っていた CLI を起こせなかったため送れませんでした。${said}`,
					},
				]);
			expect(asked).toBe(1);
			expect(conversation.facts().observation.failure).toBeUndefined();
		},
	);
});
