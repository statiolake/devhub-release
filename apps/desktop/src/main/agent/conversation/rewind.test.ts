/**
 * The real host, the fake agent playing a Claude that is started again at the
 * cut (`claude-rewind.*.ndjson`), the real Claude adapter and conversation, and
 * a second DevHub attaching to what the first left.
 */

import { conversationWith } from "./ports.testKit.js";
import { reapHostGroups, spawnHostGroup } from "./hostGroups.testKit.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { rewindTargets } from "../../../model/conversationReadings.js";
import { LocalRuntime } from "../../runtime/local.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { HostLink } from "./hostLink.js";
import { turnsEnded, idle, until } from "./conversation.testKit.js";
import {
	FAKE_AGENT,
	said,
	scratchAgent,
	hostedCli,
	hostedOn,
	readsBackSame,
} from "./hostedAgent.testKit.js";

afterEach(() => {
	reapHostGroups();
});

describe("rewinding through a real host", () => {
	const FIXTURES = fileURLToPath(
		new URL("../../../../test/fixtures/agent-conversation/", import.meta.url),
	);

	it("starts the fake Claude again at the cut before an earlier message, drops every turn from it on, and a new DevHub replays to the same", async () => {
		const { directory } = scratchAgent("devhub-edit-");
		// A resumed launch: its argv already picks a session.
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
		expect(said(conversation.reading().transcript)).toEqual([
			"> Say one",
			"< One.",
		]);
		await until(conversation, idle);
		await conversation.submit("Say four", []);
		await until(conversation, turnsEnded(2));
		expect(said(conversation.reading().transcript)).toEqual([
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
