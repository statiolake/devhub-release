/**
 * Moving a running Bash command to the background inside a GUI Agent, end to
 * end on this machine: the real host, the fake agent playing a Claude whose
 * foreground command waits until it is asked to move
 * (`claude-background.ndjson`, in the shapes Claude Code 2.1.325 declares),
 * the real Claude adapter and conversation.
 */

import { anAgentId } from "../../../model/ids.testKit.js";
import { conversationWith } from "./ports.testKit.js";
import {
	reapHostGroups,
	spawnHostGroup,
	noHostInPlace,
} from "./hostGroups.testKit.js";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	entryId,
	workState,
	type ToolEntry,
	type Transcript,
} from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { hostOn } from "./conversationHost.js";
import { agentStateDirectory, guiAgentCli } from "./hostCommand.js";
import { HostLink } from "./hostLink.js";
import { idle, until } from "./conversation.testKit.js";
import {
	scratchHome,
	removeScratch,
	FAKE_CLAUDE,
	hostedCli,
} from "./hostedAgent.testKit.js";

const FIXTURE = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/claude-background.ndjson",
		import.meta.url,
	),
);

afterEach(() => {
	reapHostGroups();
	removeScratch();
});

const BUILD = entryId("tool:toolu_b1");

function build(transcript: Transcript): ToolEntry {
	const found = transcript.entries.find((each) => each.id === BUILD);
	if (found?.kind !== "tool") throw new Error("no build call");
	return found;
}

describe("Run in Background through a real host", () => {
	it("asks the fake Claude to move the waiting command, and the turn goes on while it runs", async () => {
		const home = scratchHome("devhub-background-");
		const directory = agentStateDirectory(
			home,
			"0123456789ab",
			anAgentId("00000000-0000-4000-8000-0000000000b8"),
		);
		mkdirSync(directory, { recursive: true });
		const profile = FAKE_CLAUDE;
		const command = hostedCli(directory, profile);
		spawnHostGroup(command.file, command.args, {
			env: { ...process.env, FAKE_AGENT_SCRIPT: FIXTURE },
		});

		const conversation = conversationWith({
			host: hostOn(
				new HostLink(new LocalRuntime(), directory),
				(session) => guiAgentCli(profile, { env: {} }, session),
				noHostInPlace,
			),
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await until(conversation, idle);
		const say = (text: string) => conversation.submit(text, []);

		await say("Build it");
		// The command the turn waits on is offered once the CLI made it a task.
		await until(
			conversation,
			(transcript) => transcript.foregroundTasks.length === 1,
		);
		expect(conversation.reading().transcript.foregroundTasks).toEqual([
			{ id: "b7", call: BUILD },
		]);
		expect(build(conversation.reading().transcript).status).toBe("running");

		// The fake exits if the line DevHub writes is not the fixture's.
		await conversation.command({ kind: "background", call: BUILD });
		await until(conversation, idle);
		const after = conversation.reading().transcript;
		expect(after.foregroundTasks).toEqual([]);
		expect(build(after).status).toBe("succeeded");
		expect(workState(build(after))).toBe("running");
		expect(after.backgroundTasks).toMatchObject([
			{ id: "b7", kind: "shell", title: "Build the app", call: BUILD },
		]);
		const said = after.entries.flatMap((entry) =>
			entry.kind === "assistant"
				? entry.blocks.flatMap((block) =>
						block.kind === "text" ? [block.markdown] : [],
					)
				: [],
		);
		expect(said).toEqual(["The build goes on in the background."]);

		await say("Done yet?");
		await until(
			conversation,
			(transcript) =>
				idle(transcript) && transcript.backgroundTasks.length === 0,
		);
		const done = conversation.reading().transcript;
		expect(workState(build(done))).toBe("succeeded");
		expect(build(done).background).toEqual({
			state: "succeeded",
			summary: "Build the app",
		});
		await conversation.stop();
	}, 30_000);
});
