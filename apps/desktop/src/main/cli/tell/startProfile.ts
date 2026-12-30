/**
 * The rules for the profile a start of an Agent names. Each says what is wrong
 * as a line in `missing` (`missing.ts`).
 */

import { MANAGED_OR_NOT } from "../../../model/verbCards.js";
import type { TaskNumber } from "../../../model/orchestrationNumbers.js";
import type { TellPorts, TellClock } from "./ports.js";
import { type TellProfile } from "../../shell/agentProfiles.js";
import type { TellCall } from "./call.js";
import {
	noProfile,
	memberProblemWords,
	profileRowText,
} from "./words/profile.js";
import {
	memberProfileProblem,
	startProfileProblem,
} from "../../../model/startRules.js";
import { modelKindProblem } from "../../../model/agentModel.js";
import { turnReadable, terminalAgentRefusal } from "../../../model/turns.js";
import { UNMANAGED_IS_THE_PERSONS, unfollowedTold } from "./words/agent.js";
import { profileNames } from "../../../model/configuredProfiles.js";
import { PROFILE_CHOSEN_BY } from "../../../model/agentProfile.js";

type Ports = Pick<TellPorts, "profiles">;

export function modelFits(
	profile: TellProfile | undefined,
	model: string | undefined,
	missing: string[],
): void {
	if (model === undefined || profile === undefined) return;
	const problem = modelKindProblem(profile.kind, profile.id);
	if (problem !== undefined) missing.push(problem);
}

/**
 * `flags` give the new Agent words of DevHub's, which only one whose turns it
 * reads is ever told (`turnReadable`).
 */
export function requiredFollowed(
	profile: TellProfile | undefined,
	flags: string,
	missing: string[],
): void {
	if (profile !== undefined && !turnReadable(profile))
		missing.push(
			unfollowedTold(
				`${profile.id} のエージェントには ${flags} を伝えられません`,
			),
		);
}

export function requiredManaged(
	call: TellCall,
	managed: boolean | undefined,
	profile: TellProfile | undefined,
	task: TaskNumber | undefined,
	missing: string[],
	/** `issue assign`: its own refusal names the Issue's task. */
	issueTask = false,
): void {
	const terminal = profile !== undefined && !turnReadable(profile);
	if (terminal && (managed === true || task !== undefined))
		missing.push(
			terminalAgentRefusal(
				`${profile.id} は GUI のない ${profile.kind} のプロファイルでターミナルで動くので、${managed === true ? "--managed" : "--task"} とは使えません`,
			),
		);
	if (managed === undefined)
		missing.push(
			`--managed か --unmanaged を付けてください: ${MANAGED_OR_NOT}`,
		);
	else if (managed === false && call.callerIsOrchestratorSide())
		missing.push(UNMANAGED_IS_THE_PERSONS);
	else if (managed && task === undefined && !terminal && !issueTask)
		missing.push(
			"--managed には --task <t> を付けてください: 管理下のエージェントはタスクの作業をします (新しい作業なら先に task new、手伝いを頼むなら agent child)",
		);
}

export function requiredProfile(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	id: string | undefined,
	missing: string[],
): TellProfile | undefined {
	const profiles = ports.profiles();
	const names = profileNames(profiles);
	if (id === undefined) {
		missing.push(
			call.callerIsOrchestratorSide()
				? `--profile を付けてください: それぞれの${PROFILE_CHOSEN_BY}を見て、メンバーのプロファイルを自分で選んでください。${memberCandidates(ports, clock)}`
				: `--profile を付けてください: ${names} (devhub --tell profile list で確かめられます)`,
		);
		return undefined;
	}
	const profile = profiles.find((one) => one.id === id);
	if (profile === undefined) missing.push(noProfile(id, profiles));
	return profile;
}

export function startableProfile(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	profile: TellProfile | undefined,
	task: TaskNumber | undefined,
	missing: string[],
): void {
	if (profile === undefined) return;
	const problem = startProfileProblem(
		profile,
		call.startSide(),
		task !== undefined,
	);
	if (problem === undefined) return;
	missing.push(
		`${profile.id} ではいまメンバーを動かせません: ${memberProblemWords(profile, problem, clock.now())}。${PROFILE_CHOSEN_BY}を見て、別のものを選んでください。${memberCandidates(ports, clock)}`,
	);
}

function memberCandidates(ports: Ports, clock: TellClock): string {
	const now = clock.now();
	const rows = ports
		.profiles()
		.filter((one) => memberProfileProblem(one) === undefined);
	return rows.length === 0
		? "いまメンバーを動かせるプロファイルはありません (どれも bare か、GUI がないか、上限です。どれがいつまでかは devhub --tell profile list で分かります)。"
		: `いまメンバーを動かせるプロファイル:\n${rows.map((row) => profileRowText(row, now)).join("\n")}`;
}
