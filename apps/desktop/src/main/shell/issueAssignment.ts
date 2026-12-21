/**
 * The decisions assigning an Issue makes that are not a person's answer,
 * written once.
 *
 * - **GUI or terminal.** Nobody chooses it: a new agent is a GUI wherever its
 *   profile's kind has one, else a terminal (`profilePresentation`,
 *   statiolake/project-items#337). The agent picker's row, the Assign Issue
 *   sheet, the Sidebar's button, New Agent and `devhub --tell` all start it
 *   the same way.
 * - **How the first message goes out.** Always sent, as the new Agent's
 *   first message; behind the review sheet only when the action asks for one
 *   (`confirm_before_send`) and the caller is the window — a command line is
 *   the decision (`review: false`).
 */

import {
	profilePresentation,
	type ConfiguredAgentProfile,
} from "../../model/config.js";
import { AgentProfile, agentProfileId } from "../../model/domain.js";

/** A configured profile as the model runs it, its presentation decided. */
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
		profilePresentation(profile),
		chosenModel,
		new Map(Object.entries(profile.secret_env ?? {})),
		profile.bare === true,
	);
}

/**
 * Whether an Issue action's first message is shown for review before it is
 * sent: the action's `confirm_before_send`, unless the caller says there is to
 * be no sheet.
 */
export function issuePromptReview(
	action: { readonly confirm_before_send: boolean },
	how: { readonly review?: boolean } = {},
): boolean {
	return how.review ?? action.confirm_before_send;
}
