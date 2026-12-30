/**
 * What answers a short text step of DevHub's own, `quick_text` or the screener;
 * or why nothing does, with what to set and where. `main/shell/quickText.ts`
 * runs it.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { kindTakes } from "../../model/agentProfile.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { WorkspaceId } from "../../model/ids.js";
import {
	PURPOSE_NAMES,
	type PurposePick,
	purposePlace,
	purposeRow,
	type QuickStep,
	skippedWords,
} from "../../model/orchestratorPurposes.js";
import { Refusal } from "../../model/refusal.js";
import type { OneShotKind } from "../agent/conversation/bareOneShot.js";
import type { AgentProfiles } from "../shell/agentProfiles.js";

export const LEADER_WORKSPACE_CLOSED =
	"リーダーのワークスペースが開いていません";

export function stepOn(
	step: QuickStep,
	profile: Pick<ConfiguredAgentProfile, "id">,
): string {
	return `${step} (${profile.id})`;
}

export type Answerer =
	/** Only through Claude's API route, which a one-shot run is not given. */
	| {
			readonly kind: "one-shot";
			readonly profile: ConfiguredAgentProfile;
			readonly cli: OneShotKind;
	  }
	| {
			readonly kind: "session";
			readonly profile: ConfiguredAgentProfile;
			readonly workspaceId: WorkspaceId;
	  }
	| { readonly kind: "none"; readonly reason: Refusal };

export interface AnswererFacts {
	readonly pick: PurposePick;
	readonly configured: AgentProfiles["configured"];
	/** While it is open. */
	readonly workspaceId: WorkspaceId | undefined;
}

/**
 * `none` when no profile is named or usable. Throws where the profile chosen
 * cannot be run for it.
 */
export function quickAnswerer(
	step: QuickStep,
	{ pick, configured, workspaceId }: AnswererFacts,
): Answerer {
	const where = purposePlace(step);
	if (pick.kind === "exhausted") {
		return {
			kind: "none",
			reason: new Refusal(
				`no profile of [orchestrator.purposes] ${step} is usable now (${skippedWords(pick.skipped)}). Add one that is, or try again once one is`,
				`${purposeRow(step)}が今はどれも使えません（${skippedWords(pick.skipped, "shown")}）。${where}に使えるものを足すか、使えるようになってからもう一度試してください。`,
			),
		};
	}
	const profile =
		pick.kind === "profile" ? configured(pick.profile) : undefined;
	if (pick.kind === "unset" || profile === undefined)
		return {
			kind: "none",
			reason: new Refusal(
				`no profile is set for ${step}: name one in [orchestrator.purposes] ${step} (${SETTINGS_FILE_NAME}, or the Orchestrator section of Settings) and try again`,
				`${purposeRow(step)}が選ばれていません。${where}で選んでから、もう一度試してください。`,
			),
		};
	if (profile.bare === true) {
		const name = stepOn(step, profile);
		if (!kindTakes(profile.kind, "bare"))
			throw new Refusal(
				`${name}: a bare ${profile.kind} profile has no one-shot mode DevHub runs (Claude's -p and Codex's exec only)`,
				`プロファイル「${profile.display_name}」は${PURPOSE_NAMES[step]}に使えません。Claude か Codex のプロファイルを選んでください。`,
			);
		if (pick.route === "api")
			throw new Refusal(
				`${name}: its plan is out and only the API key is left, which a bare profile's one-shot run does not use (it runs on the CLI's own sign-in). Add a profile with room to [orchestrator.purposes] ${step}`,
				`プロファイル「${profile.display_name}」は使用上限に達しています。${where}に余裕のあるプロファイルを足してください。`,
			);
		return { kind: "one-shot", profile, cli: profile.kind };
	}
	if (workspaceId === undefined)
		throw new Refusal(
			`${LEADER_WORKSPACE_CLOSED}。${PURPOSE_NAMES[step]}のセッションはそこで動きます`,
		);
	return { kind: "session", profile, workspaceId };
}
