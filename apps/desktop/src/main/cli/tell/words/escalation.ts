import type { EscalationNumber } from "../../../../model/orchestrationNumbers.js";
import type { RaisedBy } from "../../../../model/screening.js";
import { escalationRef } from "../../../../model/raised.js";
import { dateTime } from "../../../../model/clockTime.js";
import { causeLine } from "../../../../model/escalations.js";
import {
	screenerNoted,
	MEMBERS_SCREENED,
	LEADERS_SCREENED,
	BACK_TO_LEADER,
	DRAFT_SHOWN_WHEN,
	RAISED_BY_NO_AGENT,
} from "../../../../model/ruleCards.js";
import type {
	EscalationTold,
	EscalationWire,
} from "../../../../ipc/orchestratorBoard.js";
import type { AttachmentFile } from "../../../orchestrator/attachments.js";
import { originLine, raisedLine } from "./raised.js";

export const OUT_AT_TURNS_END =
	"あなたの番が終わると (タスクにほかのエスカレーションが出ていなければ)";

export const editableUntilThen = (number: EscalationNumber): string =>
	`それまでは escalation edit ${String(number)} --title <t> --body - で直せます。`;

export function checksWords(checks: readonly string[] | undefined): string {
	return checks === undefined || checks.length === 0
		? ""
		: `\n上げましたが、次の点に気づきました (スクリーナーも確かめます):\n${checks.map((one) => `- ${one}`).join("\n")}`;
}

/** `origin: devhub (devhub_bug …)`, `origin: member (proceed, step publish)`. */
function originWords(one: EscalationWire): string {
	// A row's subject begins with its kind, which beside it would be said twice.
	const kind = [
		one.subject ?? one.kind,
		one.step === undefined ? undefined : `step ${one.step}`,
	].filter((part) => part !== undefined);
	return originLine(one.origin, kind.join(" "));
}

export function escalationLines(one: EscalationTold): string[] {
	return [
		raisedLine(escalationRef(one.number), one.title, one.state),
		originWords(one),
		...(one.cause === undefined ? [] : [causeLine(one.cause)]),
		...(one.screener === undefined
			? []
			: [screenerNoted(one.screener, one.origin)]),
		...(one.returns ?? []).flatMap(({ reason, reply }) => [
			`前の差し戻し: ${reason}`,
			`上げた者の返事: ${reply}`,
		]),
		...(one.links.length === 0 ? [] : [`links: ${one.links.join(" ")}`]),
		`--- the question, ${dateTime(one.question.at)}`,
		one.question.markdown,
		...(one.question.options === undefined
			? []
			: [
					`options: ${one.question.options.map((option) => JSON.stringify(option)).join(", ")}`,
				]),
		...(one.answer === undefined
			? []
			: [
					`--- マスターの答え、${dateTime(one.answer.at)}${one.answer.option === undefined ? "" : ` (option ${JSON.stringify(one.answer.option)})`}`,
					one.answer.markdown,
				]),
		...(one.withdrawn === undefined
			? []
			: [
					`--- withdrawn ${dateTime(one.withdrawn.at)}${one.withdrawn.note === undefined ? "" : `: ${one.withdrawn.note}`}`,
				]),
	];
}

/** The labels given, keyed by each link as it was checked. */
export function labelsFor(
	given: readonly string[],
	checked: readonly string[],
	labels: Readonly<Record<string, string>> | undefined,
): { readonly linkLabels?: Readonly<Record<string, string>> } {
	if (labels === undefined) return {};
	const out: Record<string, string> = {};
	given.forEach((link, index) => {
		const label = labels[link];
		if (label !== undefined) out[checked[index] ?? link] = label;
	});
	return Object.keys(out).length === 0 ? {} : { linkLabels: out };
}

export function attachedWords(files: readonly AttachmentFile[]): string {
	return files.length === 0
		? ""
		: ` 画像を ${String(files.length)} 枚、本文の置いた箇所に添付しました。`;
}

/**
 * What becomes of draft `id` (`docs/orchestrator.md`, "Raising one: a draft").
 * `screened`: it goes to a leader turn first. One raised by no agent (not
 * `byAgent`) has no turn to wait for, nor a raiser to amend it.
 */
export function draftWords(
	number: EscalationNumber,
	origin: RaisedBy,
	screened: boolean,
	byAgent: boolean,
): string {
	// Where the screener sends it on: one level up from whoever raised it.
	const next = !screened
		? "マスターのボードに出る"
		: origin === "member"
			? MEMBERS_SCREENED
			: `${LEADERS_SCREENED} (${BACK_TO_LEADER})`;
	if (!byAgent)
		return `${DRAFT_SHOWN_WHEN}に進みます: ${next}。続きを決めるのはリーダーです: ${RAISED_BY_NO_AGENT}。`;
	return `下書きです。あなたの番が終わると進みます: ${next}。${editableUntilThen(number)}ほかの作業を続けてください (答えは${origin === "member" ? "あなたかリーダー" : "リーダー"}に届きます)。`;
}
