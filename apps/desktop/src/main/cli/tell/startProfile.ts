/**
 * The rules for the profile a start of an Agent names (`agent new`, `issue
 * assign`): that it is named, and that an Agent of it can be what it is started
 * as. Each says what is wrong as a line in `missing` (`missing.ts`).
 */

import type { TaskId } from "../../../model/orchestrationIds.js";
import type { TellPorts, TellClock } from "./ports.js";
import { type TellProfile } from "../../shell/agentProfiles.js";
import type { TellCall } from "./call.js";
import { startsFromOrchestratorSide } from "./starts.js";
import {
	noProfile,
	memberProfileProblem,
	profileRowText,
} from "./words/profile.js";
import { modelKindProblem } from "../../../model/agentModel.js";
import { turnReadable, terminalAgentRefusal } from "../../../model/turns.js";
import { UNMANAGED_IS_THE_PERSONS, unfollowedTold } from "./words/agent.js";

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
	const terminal = profile?.presentation === "tui";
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
			"--managed には --task <t> を付けてください: 管理下のエージェントはタスクの作業をします (メンバーの下請けなら --task <そのタスク>、新しい作業なら先に task new)",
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
	const names = profiles.map((one) => one.id).join(", ") || "なし";
	if (id === undefined) {
		missing.push(
			startsFromOrchestratorSide(call)
				? `--profile を付けてください: それぞれの得手不得手とプランの残りを見て、メンバーのプロファイルを自分で選んでください。${memberCandidates(ports, clock)}`
				: `--profile を付けてください: ${names} (devhub --tell profile list で確かめられます)`,
		);
		return undefined;
	}
	const profile = profiles.find((one) => one.id === id);
	if (profile === undefined) missing.push(noProfile(id, profiles));
	return profile;
}

/**
 * From the orchestrator's side, a profile with a GUI: DevHub reads, waits
 * on and forks GUI agents only, so a terminal one would be work nobody
 * sees. Whether an agent is a GUI is its profile's kind's, never a flag.
 *
 */
export function requiredGui(
	call: TellCall,
	profile: TellProfile | undefined,
	missing: string[],
): void {
	if (
		startsFromOrchestratorSide(call) &&
		profile !== undefined &&
		profile.presentation !== "gui"
	)
		missing.push(
			`リーダーの側から始めるのは GUI エージェントだけですが、${profile.id} は GUI のない ${profile.kind} のプロファイルです (ターミナルでしか動きません)。GUI のあるプロファイルを指定してください (devhub --tell profile list)`,
		);
}

/**
 * A profile a member cannot run on now (`memberProfileProblem`),
 * refused with why and the profiles it may run on. From the
 * orchestrator's side every problem counts: bare, no GUI, at its limit
 * now — the leader chose it and chooses again. A start for a task from
 * the person's own terminal is refused only on a bare profile (it could
 * never report); the person's own GUI Agent may start on one, and on a
 * profile at its limit (theirs to judge).
 */
export function memberRefused(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
	profile: TellProfile | undefined,
	task: TaskId | undefined,
	missing: string[],
): void {
	if (profile === undefined) return;
	const orchestrator = startsFromOrchestratorSide(call);
	if (!orchestrator && (task === undefined || profile.bare !== true)) return;
	const problem = memberProfileProblem(profile, clock.now());
	// No GUI from the orchestrator's side is `requiredGui`'s to say.
	if (problem === undefined || problem.kind === "no_gui") return;
	missing.push(
		`${profile.id} ではいまメンバーを動かせません: ${problem.words}。得手不得手とプランの残りを見て、別のものを選んでください。${memberCandidates(ports, clock)}`,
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
		.filter((one) => memberProfileProblem(one, now) === undefined);
	return rows.length === 0
		? "いまメンバーを動かせるプロファイルはありません (どれも bare か、GUI がないか、上限です。どれがいつまでかは devhub --tell profile list で分かります)。"
		: `いまメンバーを動かせるプロファイル:\n${rows.map((row) => profileRowText(row, now)).join("\n")}`;
}
