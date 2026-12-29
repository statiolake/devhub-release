/**
 * The rules for the profile a start of an Agent names (`agent new`, `issue
 * assign`): that it is named, and that an Agent of it can be what it is started
 * as. Each says what is wrong as a line in `missing` (`missing.ts`).
 */

import type { TaskId } from "../../../model/orchestrationIds.js";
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

/** A `--model` the profile cannot take, as a line in `missing` (`agentModel.ts`). */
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
 * `flags` give the new Agent words of DevHub's: only an Agent whose state
 * is known is ever told any (`turnReadable`); else a line in `missing`,
 * before anything is made.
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

/**
 * `--managed|--unmanaged`, which must be given; else a line in `missing`.
 * A terminal (a profile with no GUI: `custom`) is never managed nor bound
 * to a task (`turnReadable`).
 */
export function requiredManaged(
	call: TellCall,
	managed: boolean | undefined,
	profile: TellProfile | undefined,
	task: TaskId | undefined,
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
			"--managed か --unmanaged を付けてください: --managed は Orchestrator の管理下に置き (不変条件で見張り、状態を報告します)、--unmanaged はマスターのものとして残します",
		);
	else if (managed === false && call.callerIsOrchestratorSide())
		missing.push(UNMANAGED_IS_THE_PERSONS);
	// A managed agent works on a task, named: never the caller's own
	// filled in (the CLI is strict).
	else if (managed && task === undefined && !terminal && !issueTask)
		missing.push(
			"--managed には --task <t> を付けてください: 管理下のエージェントはタスクの作業をします (新しい作業なら先に task new、手伝いを頼むなら agent child)",
		);
}

/**
 * `--profile`, which must be given and be one of `profile list`; else a
 * line in `missing`. Nothing chooses it for anyone: from the
 * orchestrator's side the leader chooses a member's profile at every
 * start, so the refusal there lists the profiles a member may run on now
 * with what each is good at and has left (`memberCandidates`).
 */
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

/**
 * A profile this start may not run on (`startProfileProblem`), refused with
 * why and the profiles a member may run on now, to choose from.
 */
export function startableProfile(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	profile: TellProfile | undefined,
	task: TaskId | undefined,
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

/**
 * The profiles a member may run on now (`memberProfileProblem` finds
 * nothing), each as `profile list` shows it — what its plan has left
 * and its description — for a refusal that asks the leader to choose.
 */
function memberCandidates(ports: Ports, clock: TellClock): string {
	const now = clock.now();
	const rows = ports
		.profiles()
		.filter((one) => memberProfileProblem(one) === undefined);
	return rows.length === 0
		? "いまメンバーを動かせるプロファイルはありません (どれも bare か、GUI がないか、上限です。どれがいつまでかは devhub --tell profile list で分かります)。"
		: `いまメンバーを動かせるプロファイル:\n${rows.map((row) => profileRowText(row, now)).join("\n")}`;
}
