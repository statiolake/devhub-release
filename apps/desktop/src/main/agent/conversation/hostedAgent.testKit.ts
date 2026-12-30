/** The fake agent under a real host, in a state directory of the test's own. */

import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hostOn } from "./conversationHost.js";
import {
	agentStateDirectory,
	guiAgentCli,
	hostSessionCommand,
} from "./hostCommand.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { noHostInPlace } from "./hostGroups.testKit.js";
import { HostLink } from "./hostLink.js";
import { expect } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { until } from "./conversation.testKit.js";
import { claudeOn } from "./ports.testKit.js";
import { makeTempDir } from "../../../model/temp.testKit.js";

export const FAKE_AGENT = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/fake-agent.sh",
		import.meta.url,
	),
);

export const FAKE_CLAUDE = {
	kind: "claude",
	command: "/bin/sh",
	args: [FAKE_AGENT],
	env: new Map<string, string>(),
} as const;

export const hostedCli = (
	directory: string,
	profile: Parameters<typeof guiAgentCli>[0],
) => hostSessionCommand(directory, guiAgentCli(profile, { env: {} }));

/** The host of `profile`'s CLI over `link`, on a machine where none runs yet. */
export const hostedOn = (
	link: HostLink,
	profile: Parameters<typeof guiAgentCli>[0],
) =>
	hostOn(
		link,
		(session) => guiAgentCli(profile, { env: {} }, session),
		noHostInPlace,
	);

/** An Agent's state directory, made in a home of its own. */
export function scratchAgent(prefix: string): {
	readonly home: string;
	readonly directory: string;
} {
	const home = makeTempDir(prefix);
	const directory = agentStateDirectory(
		home,
		"0123456789ab",
		anAgentId("00000000-0000-4000-8000-0000000000e1"),
	);
	mkdirSync(directory, { recursive: true });
	return { home, directory };
}

/** What was said: the person's messages (`> `) and the Agent's text (`< `). */
export function said(transcript: Transcript): string[] {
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

/**
 * A later DevHub over the state in `directory` reads the conversation back as
 * `live` was, and writes the CLI nothing for it.
 */
export async function readsBackSame(
	directory: string,
	profile: Parameters<typeof guiAgentCli>[0],
	live: Transcript,
): Promise<void> {
	const link = new HostLink(new LocalRuntime(), directory);
	const written = (await link.sentLog()).length;
	const again = claudeOn(hostedOn(link, profile), "boot-b");
	again.start();
	await until(
		again,
		// The whole past read: what it shows is all of it (`restoring`).
		(transcript) =>
			transcript.entries.length === live.entries.length &&
			!transcript.restoring,
	);
	expect(again.reading().transcript).toEqual(live);
	expect(await link.sentLog()).toHaveLength(written);
	await again.stop();
}
