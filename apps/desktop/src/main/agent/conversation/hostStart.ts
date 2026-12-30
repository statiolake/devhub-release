/**
 * What a running GUI Agent host's environment was composed from, and whether a
 * start of its CLI needs a host of its own (`RestartedCli.freshHost`;
 * `docs/agent-gui.md`, "The host, the journal, and restarts").
 *
 * The profile's variables and secrets, the account's `CLAUDE_CONFIG_DIR` and
 * the login environment of the DevHub that started the host are all this one
 * fact. A host this DevHub neither launched nor started in another's place has
 * no `HostStart`: what it was composed from is not known.
 */

import type { AgentProfile } from "../../../model/agentProfile.js";

export interface HostStart {
	/** The very object the model held then. */
	readonly profile: AgentProfile;
	/** The Claude account it ran on (`claudeAccounts.ts`); undefined: none managed. */
	readonly account: string | undefined;
}

/**
 * Whether starting the CLI as `now` needs a host other than the one started as
 * `host`. `undefined`: a host this DevHub did not start.
 */
export function startsAnotherHost(
	host: HostStart | undefined,
	now: HostStart,
): boolean {
	return (
		host === undefined ||
		now.profile !== host.profile ||
		now.account !== host.account
	);
}
