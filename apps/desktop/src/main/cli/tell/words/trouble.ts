import { actorNamed } from "../../../../model/screening.js";
import { taskMark } from "../../../../model/orchestrationNumbers.js";
import { troubleRef } from "../../../../model/raised.js";
import { dateTime } from "../../../../model/clockTime.js";
import {
	TROUBLE_BUTTONS,
	troubleButtons,
	troubleText,
	troubleEndWords,
	type Trouble,
	RAN_OUT,
	holdsWords,
} from "../../../../model/troubles.js";
import type {
	PastTroubleWire,
	TroubleWire,
} from "../../../../ipc/orchestratorBoard.js";
import { originLine, raisedLine } from "./raised.js";

export function troubleStateWord(one: Pick<Trouble, "seen">): "open" | "seen" {
	return one.seen === undefined ? "open" : "seen";
}

/**
 * In the form of an escalation's (`escalationLines`), so that the two read
 * alike.
 */
export function troubleLines(one: TroubleWire): string[] {
	const how = [
		one.ranOut === true ? RAN_OUT : undefined,
		one.blocking
			? `blocking: ${holdsWords(one.together)}`
			: one.about === undefined
				? "separate"
				: `separate, from ${taskMark(one.about)}`,
	].filter((part) => part !== undefined);
	const actions = troubleButtons(one).map((button) => TROUBLE_BUTTONS[button]);
	return [
		raisedLine(troubleRef(one.number), one.title, troubleStateWord(one)),
		originLine(one.origin, how.join(", ")),
		...(one.revised ?? []).map(
			(each) => `revised: by ${actorNamed(each.by)}, ${dateTime(each.at)}`,
		),
		`--- the report, ${dateTime(one.at)}`,
		troubleText(one),
		`actions: ${actions.map((action) => JSON.stringify(action)).join(", ")}`,
	];
}

export function pastTroubleLine(one: PastTroubleWire): string {
	return `${raisedLine(troubleRef(one.number), one.title, one.how)} ${dateTime(one.at)}: ${troubleEndWords(one)}`;
}
