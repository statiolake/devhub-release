/**
 * The command an Agent profile starts, as the Agent's own machine names it.
 */

import type { AgentProfile } from "../../model/agentProfile.js";
import type {
	MissingProgram,
	ConfiguredProgram,
} from "../../model/configuredProgram.js";
import type { Runtime } from "../runtime/runtime.js";

/**
 * A profile with its command looked up.
 *
 * The command is looked up on `runtime`, which is the Workspace's machine and
 * so the Agent's: a Workspace in a container runs its Agent in that container,
 * and a profile naming `/workspaces/api/agent.sh` names a file there, not on
 * this Mac. `searchPath` is this Mac's launch PATH, which only the local
 * runtime reads; a remote one searches under its own login environment.
 */
export async function resolveAgentProfile<
	Profile extends Pick<AgentProfile, "command">,
>(
	runtime: Pick<Runtime, "resolveProgram">,
	profile: Profile,
	searchPath: string,
): Promise<
	{ readonly kind: "resolved"; readonly profile: Profile } | MissingProgram
> {
	const resolved: ConfiguredProgram = await runtime.resolveProgram(
		profile.command,
		searchPath,
	);
	if (resolved.kind === "unavailable") return resolved;
	return {
		kind: "resolved",
		profile: {
			...profile,
			command: resolved.value,
		},
	};
}
