/**
 * What a running GUI Agent host's environment was composed from, and
 * whether a start of its CLI needs a host of its own (`RestartedCli.freshHost`).
 *
 * A host starts its CLI again in place with the environment it was started
 * with (`HostLink.restart`), so a start whose environment is another one
 * must not be made in place: the profile's variables and secrets after a
 * switch of profile, the next account's `CLAUDE_CONFIG_DIR` after a move
 * of account (`claudeAccounts.ts`). Both are this one fact.
 */

import type { AgentProfile } from "../../../model/domain.js";

export interface HostStart {
	/** The Agent's profile (the very object the model held then). */
	readonly profile: AgentProfile;
	/** The Claude account it ran on (`claudeAccounts.ts`); undefined: none managed. */
	readonly account: string | undefined;
}

/** Whether starting the CLI as `now` needs a host other than the one started as `host`. */
export function startsAnotherHost(host: HostStart, now: HostStart): boolean {
	return now.profile !== host.profile || now.account !== host.account;
}
