import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentProfileId } from "../../model/ids.js";

/** A configured profile as the model runs it. */
export function toDomainProfile(
	profile: ConfiguredAgentProfile,
	/** The model the start chose over the profile's, already in `profile.args`. */
	chosenModel?: string,
): AgentProfile {
	return AgentProfile.create(
		agentProfileId(profile.id),
		profile.display_name,
		profile.kind,
		profile.command,
		profile.args,
		new Map(Object.entries(profile.env)),
		chosenModel,
		new Map(Object.entries(profile.secret_env ?? {})),
		profile.bare === true,
	);
}
