import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { processProfileOf } from "../secrets/secretLaunch.js";

export function toDomainProfile(
	profile: ConfiguredAgentProfile,
	chosenModel?: string,
): AgentProfile {
	const { id, displayName, args, env, secretEnv } = processProfileOf(profile);
	return AgentProfile.create(
		id,
		displayName,
		profile.kind,
		profile.command,
		args,
		env,
		chosenModel,
		secretEnv,
		profile.bare === true,
	);
}
