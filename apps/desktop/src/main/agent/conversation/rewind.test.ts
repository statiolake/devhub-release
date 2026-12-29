/**
 * Rewinding to before an earlier message, end to end on this machine: the
 * real host, the fake agent playing a Claude that is started again at the cut
 * (`claude-rewind.*.ndjson`), the real Claude adapter and conversation — and
 * a second DevHub attaching to what the first left.
 */

import { anAgentId } from "../../../model/ids.testKit.js";
import { conversationWith } from "./ports.testKit.js";
import { reapHostGroups, spawnHostGroup } from "./hostGroups.testKit.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { rewindTargets } from "../../../model/conversationReadings.js";
import { LocalRuntime } from "../../runtime/local.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import type { AgentConversation } from "./conversation.js";
import { agentStateDirectory } from "./hostCommand.js";
import { HostLink } from "./hostLink.js";
import { turnsEnded, idle, until } from "./conversation.testKit.js";
import {
	FAKE_AGENT,
	scratchHome,
	removeScratch,
	hostedCli,
	hostedOn,
	readsBackSame,
} from "./hostedAgent.testKit.js";

function stateDirectory(): string {
	const home = scratchHome("devhub-edit-");
	const directory = agentStateDirectory(
		home,
		"0123456789ab",
		anAgentId("00000000-0000-4000-8000-0000000000e2"),
	);
	mkdirSync(directory, { recursive: true });
	return directory;
}

afterEach(() => {
	reapHostGroups();
	removeScratch();
});

describe("rewinding through a real host", () => {
	const FIXTURES = fileURLToPath(
		new URL("../../../../test/fixtures/agent-conversation/", import.meta.url),
	);

	it("starts the fake Claude again at the cut before an earlier message, drops every turn from it on, and a new DevHub replays to the same", async () => {
		const directory = stateDirectory();
		// A resumed launch: its record already picks
		// a session, which the rewind's must replace rather than follow.
		const profile = {
			kind: "claude",
			command: "/bin/sh",
			args: [FAKE_AGENT, "--resume", "the launch's session"],
			env: new Map<string, string>(),
		} as const;
		const command = hostedCli(directory, profile);
		spawnHostGroup(command.file, command.args, {
			env: {
				...process.env,
				FAKE_AGENT_SCRIPT: join(FIXTURES, "claude-rewind.first.ndjson"),
				FAKE_AGENT_REWIND_SCRIPT: join(
					FIXTURES,
					"claude-rewind.rewound.ndjson",
				),
			},
		});

		const texts = (conversation: AgentConversation) =>
			conversation
				.reading()
				.transcript.entries.flatMap((entry) =>
					entry.kind === "user"
						? [`> ${entry.text}`]
						: entry.kind === "assistant"
							? entry.blocks.map((block) =>
									block.kind === "text" ? `< ${block.markdown}` : "",
								)
							: [],
				);

		const hosted = (link: HostLink) => hostedOn(link, profile);
		const conversation = conversationWith({
			host: hosted(new HostLink(new LocalRuntime(), directory)),
			adapter: new ClaudeAdapter("boot-a"),
		});
		conversation.start();
		await until(conversation, idle);
		for (const [index, text] of ["Say one", "Say two", "Say three"].entries()) {
			await conversation.submit(text, []);
			await until(conversation, turnsEnded(index + 1));
		}
		const { entries } = conversation.reading().transcript;
		const targets = [...rewindTargets(conversation.reading().transcript)];
		expect(
			targets.map((id) => {
				const target = entries.find((entry) => entry.id === id);
				return target?.kind === "user" ? target.text : undefined;
			}),
		).toEqual(["Say one", "Say two", "Say three"]);

		expect(await conversation.rewind(targets[1]!)).toBe("rewound");
		expect(texts(conversation)).toEqual(["> Say one", "< One."]);
		await until(conversation, idle);
		await conversation.submit("Say four", []);
		await until(conversation, turnsEnded(2));
		expect(texts(conversation)).toEqual([
			"> Say one",
			"< One.",
			"> Say four",
			"< Four.",
		]);
		const live = conversation.reading().transcript;
		await conversation.stop();

		await readsBackSame(directory, profile, live);
	}, 30_000);
});
