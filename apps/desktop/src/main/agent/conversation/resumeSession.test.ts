/**
 * The real host, the fake agent playing a Claude started again on another
 * session (`claude-resume.*.ndjson`), the real Claude adapter and conversation,
 * and a second DevHub attaching to what the first left.
 */

import { sessionId } from "../../../model/ids.js";
import { conversationWith } from "./ports.testKit.js";
import { reapHostGroups, spawnHostGroup } from "./hostGroups.testKit.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LocalRuntime } from "../../runtime/local.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { HostLink } from "./hostLink.js";
import { claudeHistoryLines } from "./claude/history.js";
import { turnsEnded, idle, until } from "./conversation.testKit.js";
import {
	said,
	scratchAgent,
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
});

describe("/resume through a real host", () => {
	it("starts the fake Claude again on the other session, draws its past in place of this one's, and a new DevHub replays to the same", async () => {
		const { directory } = scratchAgent("devhub-resume-");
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

		const restoring: boolean[] = [];
		const conversation = conversationWith({
			host: hosted(new HostLink(new LocalRuntime(), directory)),
			adapter: new ClaudeAdapter("boot-a"),
			publish: (_, event) => {
				if (event.kind === "restoring") restoring.push(event.restoring);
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
		// A first launch has no past to read.
		expect(restoring).toEqual([false]);
		await conversation.resumeSession(OTHER, history);
		const resumed = conversation.reading().transcript;
		// The other session's past was being read until the CLI had it.
		expect(restoring).toEqual([false, true, false]);
		expect(resumed.restoring).toBe(false);
		expect(resumed.session.sessionId).toBe(OTHER);
		expect(said(resumed)).not.toContain("> Say one");
		expect(said(resumed)).toContain("> List the files in src");

		await conversation.submit("Go on", []);
		await until(
			conversation,
			(transcript) =>
				idle(transcript) && said(transcript).at(-1) === "< Going on.",
		);
		const live = conversation.reading().transcript;
		expect(said(live).slice(-2)).toEqual(["> Go on", "< Going on."]);
		await conversation.stop();

		await readsBackSame(directory, profile, live);
	}, 30_000);
});
