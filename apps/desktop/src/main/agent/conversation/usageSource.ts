/**
 * A CLI asked for its account's plan limits over a process of its own: what
 * every vendor's asking shares.
 */

import type { CliName } from "../../../model/cliDefaults.js";
import { saidBy } from "../../process/lineProcess.js";
import { Refusal } from "../../../model/refusal.js";
import { AGENT_KIND_NAMES } from "../../../model/agentProfile.js";
import type { UsageReading } from "../../../model/usage.js";

export interface UsageSource {
	/** The handshake. */
	open(): Promise<void>;
	/** `undefined`: the CLI had no reading this time (not a failure). */
	read(): Promise<UsageReading | undefined>;
	/** Stop its process. Idempotent. */
	close(): void;
}

/** `words`: its own, of the refusal. */
export function usageRefused(
	kind: CliName,
	asked: string,
	words: string,
): Refusal {
	const name = AGENT_KIND_NAMES[kind];
	return new Refusal(
		`${kind} refused ${asked}: ${words}`,
		`${name} が使用量の問い合わせを断りました${saidBy(name, words)}。`,
	);
}
