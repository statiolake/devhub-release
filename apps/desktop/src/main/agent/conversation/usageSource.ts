/**
 * A CLI asked for its account's plan limits over a process of its own
 * (`main/process/lineProcess.ts`): what every vendor's asking shares
 * (`claude/usageSource.ts`, `codex/usageSource.ts`,
 * `main/shell/antigravityUsage.ts`). When one is asked, and what is done with
 * the answer, is `main/shell/usageReaders.ts`'s.
 */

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
