import type { AgentProfile } from "../../model/agentProfile.js";
import type {
	MissingProgram,
	ConfiguredProgram,
} from "../../model/configuredProgram.js";
import type { Runtime } from "../runtime/runtime.js";

/**
 * A profile with its command looked up on `runtime`, the Agent's own machine: a
 * path it names is a file there, not on this Mac.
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
