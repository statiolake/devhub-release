/**
 * An escalation in an answer.
 */

import type { RaisedBy } from "../../../../model/screening.js";
import { escalationRef } from "../../../../model/raised.js";
import { dateTime } from "../../../../model/clockTime.js";
import { causeWords } from "../../../../model/escalations.js";
import { screenerLine } from "../../../../model/ruleCards.js";
import type {
	EscalationTold,
	EscalationWire,
} from "../../../../ipc/orchestratorBoard.js";
import type { AttachmentFile } from "../../../orchestrator/attachments.js";
import { originLine, raisedLine } from "./raised.js";

/** How a draft is changed, until its raiser's turn ends. */
export const editableUntilThen = (id: EscalationTold["id"]): string =>
	`それまでは escalation edit ${String(id)} --title <t> --body - で直せます。`;

/**
 * What DevHub noticed taking an escalation and took it anyway
 * (`Escalation.checks`), said to its raiser after the rest: "" for none.
 */
export function checksWords(checks: readonly string[] | undefined): string {
	return checks === undefined || checks.length === 0
		? ""
		: `\n上げましたが、次の点に気づきました (スクリーナーも確かめます):\n${checks.map((one) => `- ${one}`).join("\n")}`;
}

/** Who raised it and as what: `origin: devhub (devhub_bug …)`, `origin: member (proceed, step publish)`. */
function originWords(one: EscalationWire): string {
	// A row's subject is the ledger's `<kind> <marks>`, its kind first: it
	// says the kind, which beside it would be said twice.
	const kind = [
		one.subject ?? one.kind,
		one.step === undefined ? undefined : `step ${one.step}`,
	].filter((part) => part !== undefined);
	return originLine(one.origin, kind.join(" "));
}

/** An escalation, its question and its answer, as `escalation show` prints it. */
export function escalationLines(one: EscalationTold): string[] {
	return [
		raisedLine(escalationRef(one.id), one.title, one.state),
		originWords(one),
		...(one.cause === undefined
			? []
			: [`起票のきっかけ: ${causeWords(one.cause)}`]),
		...(one.screener === undefined
			? []
			: [`スクリーナー: ${screenerLine(one.screener, one.origin, "message")}`]),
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
 * What becomes of draft `id` (docs/orchestrator.md, "Raising one: a draft"): shown once
 * its raiser's turn ends, its task's member is not running and the task
 * shows no other — `screened`, to a leader turn first. `byAgent`: an
 * agent raised it; one raised by no agent has no turn to wait for, nor
 * a raiser to amend it.
 */
export function draftWords(
	id: EscalationTold["id"],
	origin: RaisedBy,
	screened: boolean,
	byAgent: boolean,
): string {
	// Where the screener sends it on: one level up from whoever raised it.
	const next = !screened
		? "マスターのボードに出ます"
		: origin === "member"
			? "スクリーナーが読み、リーダーかマスターが答えます"
			: "スクリーナーが読み、マスターにしか決められないものだけがマスターのボードに出ます (差し戻し、リーダーが決められるとされたものはリーダーに返ります)";
	if (!byAgent)
		return `タスクのメンバーが動いておらず、ほかのエスカレーションが出ていなければ、${next}。答えはリーダーに届き、リーダーが続きを決めます。`;
	return `下書きです。あなたの番が終わると${next}。${editableUntilThen(id)}ほかの作業を続けてください (答えは${origin === "member" ? "あなたかリーダー" : "リーダー"}に届きます)。`;
}
