/**
 * A CLI asked for its account's plan limits over a process of its own
 * (`main/process/lineProcess.ts`): what every vendor's asking shares
 * (`claude/usageSource.ts`, `codex/usageSource.ts`,
 * `acp/antigravityUsage.ts`). When one is asked, and what is done with
 * the answer, is `main/shell/usageReaders.ts`'s.
 */

import type { CliName } from "../../../model/cliDefaults.js";
import { saidBy } from "../../process/lineProcess.js";
import { Refusal } from "../../../model/refusal.js";
import { AGENT_KIND_NAMES } from "../../../model/agentProfile.js";
import type { UsageReading } from "../../../model/usage.js";

/** One CLI's account, asked over its process. */
export interface UsageSource {
	/** The handshake. */
	open(): Promise<void>;
	/** `undefined`: the CLI had no reading this time (not a failure). */
	read(): Promise<UsageReading | undefined>;
	/** Stop its process. Idempotent. */
	close(): void;
}

/** `kind`'s CLI answered the asking of `asked` with a refusal, in its own `words`. */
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
