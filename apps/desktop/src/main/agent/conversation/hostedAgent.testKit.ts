/** The fake agent under a real host, in a state directory of the test's own. */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostOn } from "./conversationHost.js";
import { guiAgentCli, hostSessionCommand } from "./hostCommand.js";
import { noHostInPlace } from "./hostGroups.testKit.js";
import { HostLink } from "./hostLink.js";
import { expect } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { until } from "./conversation.testKit.js";
import { claudeOn } from "./ports.testKit.js";

/** The gitignored scratch root; never the OS temp directory. */
export const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../.spike/", import.meta.url),
);

export const FAKE_AGENT = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/fake-agent.sh",
		import.meta.url,
	),
);

/** The profile of a Claude that is the fake agent. */
export const FAKE_CLAUDE = {
	kind: "claude",
	command: "/bin/sh",
	args: [FAKE_AGENT],
	env: new Map<string, string>(),
} as const;

/** What runs `profile`'s CLI under a host whose state is in `directory`. */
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

const made: string[] = [];

/** A folder under the scratch root, gone with `removeScratch`. */
export function scratchHome(prefix: string): string {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	const home = mkdtempSync(join(SCRATCH_ROOT, prefix));
	made.push(home);
	return home;
}

export function removeScratch(): void {
	for (const directory of made.splice(0))
		rmSync(directory, { recursive: true, force: true });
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
