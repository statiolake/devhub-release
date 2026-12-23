/**
 * An agent profile in an answer.
 */

import { clockAt } from "../../../orchestrator/eventWords.js";
import { NO_PLAN_LIMITS } from "../../../../model/usage.js";
import { type TellProfile } from "../../../shell/agentProfiles.js";

/**
 * Why a member cannot run on `profile` now; undefined: it can. One rule for
 * every start from the orchestrator's side (`memberRefused`) and for
 * `profile list`'s mark: a bare profile has no tools and so no `devhub`
 * CLI, so a member on it could never report; DevHub starts, reads and
 * forks GUI agents only; and a profile at its limit now
 * (`TellProfile.limited`: a window at `[orchestrator] usage_limit_percent`,
 * an agent of its CLI stopped at its limit, not installed) would stop at
 * once.
 */
export function memberProfileProblem(
	profile: Pick<TellProfile, "kind" | "bare" | "presentation" | "limited">,
	now: number,
):
	| { readonly kind: "bare" | "no_gui" | "limited"; readonly words: string }
	| undefined {
	if (profile.bare === true)
		return {
			kind: "bare",
			words:
				"bare です (ツールがなく devhub CLI も使えないので、メンバーが報告できません)",
		};
	if (profile.presentation !== "gui")
		return {
			kind: "no_gui",
			words: `GUI のない ${profile.kind} のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)`,
		};
	if (profile.limited !== undefined)
		return {
			kind: "limited",
			words: `上限です: ${profile.limited.reason.message}${profile.limited.until === undefined ? "" : ` (${clockAt(profile.limited.until, now)} まで)`}`,
		};
	return undefined;
}

/**
 * One profile as `profile list` shows it: its line (id, name, kind, GUI or TUI,
 * model, purposes, bare, hidden, whether it can start here), then what its
 * plan has left and why it cannot start now, whether a member may run on
 * it (`member`, when known), then its description.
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
		`\n  ${leftWords(row.left, now)}${row.limited === undefined ? "" : `。いまは使えません: ${row.limited.reason.message}${row.limited.until === undefined ? "" : ` (${clockAt(row.limited.until, now)} まで)`}`}` +
		(row.member === undefined
			? ""
			: `\n  ${row.member === null ? "member: yes" : `member: no — ${row.member}`}`) +
		(row.description === undefined ? "" : `\n  ${row.description}`)
	);
}

/** A profile's plan left, in a line of `profile list`: `left: 5-hour 84% (resets 19:20), 7-day 61%`. */
function leftWords(left: TellProfile["left"], now: number): string {
	switch (left?.kind) {
		case undefined:
			return "left: 不明";
		case "none":
			return `left: ${NO_PLAN_LIMITS}`;
		case "windows":
			return left.windows.length === 0
				? "left: 不明"
				: `left: ${left.windows
						.map(
							(one) =>
								`${one.window} ${one.percent === null ? "?" : `${String(Math.round(one.percent))}%`}${one.resetsAt === null ? "" : ` (${clockAt(one.resetsAt, now)} にリセット)`}`,
						)
						.join(", ")}`;
	}
}

/** The refusal of a profile `id` that is not one of `profiles`. */
export function noProfile(
	id: string,
	profiles: readonly TellProfile[],
): string {
	return `プロファイル '${id}' はありません。あるのは ${profiles.map((profile) => profile.id).join(", ") || "なし"} です (devhub --tell profile list で確かめてください)。`;
}
