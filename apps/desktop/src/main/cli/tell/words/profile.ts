import { resetsWords } from "../../../../model/clockTime.js";
import { noSuchProfileWords } from "../../../../model/configuredProfiles.js";
import { clockAt } from "../../../orchestrator/eventWords.js";
import {
	NO_PLAN_LIMITS,
	percentLeft,
	usageShareWords,
} from "../../../../model/usage.js";
import type { MemberProfileProblem } from "../../../../model/startRules.js";
import { type TellProfile } from "../../../shell/agentProfiles.js";

export function noGuiWords(profile: Pick<TellProfile, "kind">): string {
	return `GUI のない ${profile.kind} のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)`;
}

function limitedWords(
	limited: NonNullable<TellProfile["limited"]>,
	now: number,
): string {
	return `${limited.reason.message}${limited.until === undefined ? "" : ` (${clockAt(limited.until, now)} まで)`}`;
}

export function memberProblemWords(
	profile: Pick<TellProfile, "kind">,
	problem: MemberProfileProblem<NonNullable<TellProfile["limited"]>>,
	now: number,
): string {
	switch (problem.kind) {
		case "bare":
			return "bare です (ツールがなく devhub CLI も使えないので、メンバーが報告できません)";
		case "no_gui":
			return noGuiWords(profile);
		case "limited":
			return `上限です: ${limitedWords(problem.limited, now)}`;
	}
}

/**
 * One profile as `profile list` shows it. `unavailable`, `member`: why not;
 * null when nothing is against it, absent when that is not known.
 */
export function profileRowText(
	row: TellProfile & {
		readonly unavailable?: string | null;
		readonly member?: string | null;
	},
	now: number,
): string {
	return (
		[
			row.id,
			row.displayName,
			row.kind,
			row.presentation.toUpperCase(),
			...(row.model === undefined ? [] : [`model ${row.model}`]),
			...(row.effort === undefined ? [] : [`effort ${row.effort}`]),
			...(row.purposes === undefined
				? []
				: [`purpose ${row.purposes.join("/")}`]),
			...(row.bare === true ? ["bare"] : []),
			...(row.hidden === true ? ["hidden"] : []),
			...(row.unavailable === undefined
				? []
				: [
						row.unavailable === null
							? "available"
							: `unavailable: ${row.unavailable}`,
					]),
		].join("  ") +
		`\n  ${leftWords(row.left, now)}${row.limited === undefined ? "" : `。いまは使えません: ${limitedWords(row.limited, now)}`}` +
		(row.member === undefined
			? ""
			: `\n  ${row.member === null ? "member: yes" : `member: no — ${row.member}`}`) +
		(row.description === undefined ? "" : `\n  ${row.description}`)
	);
}

/** `left: 5-hour 84% (resets 19:20), 7-day 61%`. */
function leftWords(left: TellProfile["left"], now: number): string {
	switch (left?.kind) {
		case undefined:
			return "left: 不明";
		case "no_plan_limits":
			return `left: ${NO_PLAN_LIMITS}`;
		case "windows":
			return left.windows.length === 0
				? "left: 不明"
				: `left: ${left.windows
						.map(
							({ window, usedPercent, resetsAt }) =>
								`${window} ${usedPercent === undefined ? "?" : usageShareWords(percentLeft(usedPercent))}${resetsAt === undefined ? "" : ` (${resetsWords(resetsAt, now)})`}`,
						)
						.join(", ")}`;
	}
}

export function noProfile(
	id: string,
	profiles: readonly TellProfile[],
): string {
	return `${noSuchProfileWords(id, profiles)}devhub --tell profile list で確かめてください。`;
}
