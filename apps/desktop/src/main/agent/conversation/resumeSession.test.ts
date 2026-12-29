/**
 * `/resume` inside a GUI Agent, end to end on this machine: the real host, the
 * fake agent playing a Claude started again on another session
 * (`claude-resume.*.ndjson`), the real Claude adapter and conversation — and a
 * second DevHub attaching to what the first left.
 */

import { anAgentId } from "../../../model/ids.testKit.js";
import { sessionId } from "../../../model/ids.js";
import { conversationWith } from "./ports.testKit.js";
import { reapHostGroups, spawnHostGroup } from "./hostGroups.testKit.js";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { agentStateDirectory } from "./hostCommand.js";
import { HostLink } from "./hostLink.js";
import { claudeHistoryLines } from "./claude/history.js";
import { turnsEnded, idle, until } from "./conversation.testKit.js";
import {
	scratchHome,
	removeScratch,
	FAKE_CLAUDE,
	hostedCli,
	hostedOn,
	readsBackSame,
} from "./hostedAgent.testKit.js";

const FIXTURES = fileURLToPath(
	new URL("../../../../test/fixtures/agent-conversation/", import.meta.url),
);
const OTHER = sessionId("00000000-0000-4000-8000-0000000000a1");

afterEach(() => {
	reapHostGroups();
	removeScratch();
});

function texts(transcript: Transcript): string[] {
	return transcript.entries.flatMap((entry) =>
		entry.kind === "user"
			? [`> ${entry.text}`]
			: entry.kind === "assistant"
				? entry.blocks.flatMap((block) =>
						block.kind === "text" ? [`< ${block.markdown}`] : [],
					)
				: [],
	);
}

describe("/resume through a real host", () => {
	it("starts the fake Claude again on the other session, draws its past in place of this one's, and a new DevHub replays to the same", async () => {
		const home = scratchHome("devhub-resume-");
		const directory = agentStateDirectory(
			home,
			"0123456789ab",
			anAgentId("00000000-0000-4000-8000-0000000000e3"),
		);
		mkdirSync(directory, { recursive: true });
		const profile = FAKE_CLAUDE;
		const command = hostedCli(directory, profile);
		const hosted = (link: HostLink) => hostedOn(link, profile);
		spawnHostGroup(command.file, command.args, {
			env: {
				...process.env,
				FAKE_AGENT_SCRIPT: join(FIXTURES, "claude-resume.first.ndjson"),
				FAKE_AGENT_RESUME_SCRIPT: join(
					FIXTURES,
					"claude-resume.resumed.ndjson",
				),
			},
		});

		// What it says of its past being read, in order.
		const restoring: boolean[] = [];
		const conversation = conversationWith({
			host: hosted(new HostLink(new LocalRuntime(), directory)),
			adapter: new ClaudeAdapter("boot-a"),
			publish: (_, event) => {
				if (event.type === "restoring") restoring.push(event.restoring);
			},
		});
		conversation.start();
		await until(conversation, idle);
		await conversation.submit("Say one", []);
		await until(conversation, turnsEnded(1));

		const history = claudeHistoryLines(
			OTHER,
			readFileSync(
				fileURLToPath(
					new URL(
						"./fixtures/claude-session-file.handwritten.jsonl",
						import.meta.url,
					),
				),
				"utf8",
			),
		);
		// A first launch has no past to read: read at once.
		expect(restoring).toEqual([false]);
		await conversation.resumeSession(OTHER, history);
		const resumed = conversation.reading().transcript;
		// The other session's past was being read until the CLI had it, and
		// is all there once the resume is over.
		expect(restoring).toEqual([false, true, false]);
		expect(resumed.restoring).toBe(false);
		expect(resumed.session.sessionId).toBe(OTHER);
		expect(texts(resumed)).not.toContain("> Say one");
		expect(texts(resumed)).toContain("> List the files in src");

		await conversation.submit("Go on", []);
		await until(
			conversation,
			(transcript) =>
				idle(transcript) && texts(transcript).at(-1) === "< Going on.",
		);
		const live = conversation.reading().transcript;
		expect(texts(live).slice(-2)).toEqual(["> Go on", "< Going on."]);
		await conversation.stop();

		await readsBackSame(directory, profile, live);
	}, 30_000);
});
