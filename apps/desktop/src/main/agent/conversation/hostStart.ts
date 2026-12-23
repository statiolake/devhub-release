/**
 * What a running GUI Agent host's environment was composed from, and
 * whether a start of its CLI needs a host of its own (`RestartedCli.freshHost`).
 *
 * A host starts its CLI again in place with the environment it was started
 * with (`HostLink.restart`), so a start whose environment is another one
 * must not be made in place: the profile's variables and secrets after a
 * switch of profile, the next account's `CLAUDE_CONFIG_DIR` after a move
 * of account (`claudeAccounts.ts`), and the machine's own environment when
 * the host is not this DevHub's. All three are this one fact.
 *
 * A host outlives the DevHub that started it (its tmux server does), and its
 * environment — the PATH and the rest of the login environment
 * (`loginEnvironment.ts`) — is that DevHub's, read once when it started. A
 * DevHub started again because that environment was wrong (a PATH without
 * the person's tools) would otherwise hand the broken one to every restart,
 * `/resume` and wake of the CLI. So a host this DevHub neither launched nor
 * started in another's place has no `HostStart` here: its composition is
 * not known, and the next start of its CLI is made in a host of this
 * DevHub's. From then on it is known, and starts are made in place again.
 */

import type { AgentProfile } from "../../../model/agentProfile.js";

export interface HostStart {
	/** The Agent's profile (the very object the model held then). */
	readonly profile: AgentProfile;
	/** The Claude account it ran on (`claudeAccounts.ts`); undefined: none managed. */
	readonly account: string | undefined;
}

/**
 * Whether starting the CLI as `now` needs a host other than the one started
 * as `host`. `undefined`: a host this DevHub did not start, whose environment
 * is an earlier DevHub's.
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
