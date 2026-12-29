/**
 * A trouble in an answer.
 */

import { taskMark } from "../../../../model/orchestrationIds.js";
import { troubleRef } from "../../../../model/raised.js";
import { dateTime } from "../../../../model/clockTime.js";
import {
	TROUBLE_BUTTONS,
	troubleButtons,
	troubleText,
	TROUBLE_ENDED,
	type Trouble,
	RAN_OUT,
	heldTogether,
} from "../../../../model/troubles.js";
import type {
	PastTroubleWire,
	TroubleWire,
} from "../../../../ipc/orchestratorBoard.js";
import { originLine, raisedLine } from "./raised.js";

/** An open trouble's state: `seen`, the person knows of it and is told no more, until its cause is gone. */
export function troubleStateWord(one: Pick<Trouble, "seen">): "open" | "seen" {
	return one.seen === undefined ? "open" : "seen";
}

/**
 * A trouble, as `task show` prints it: the form of an escalation's
 * (`escalationLines`) — its number and title, where it came from, its body,
 * and its buttons (its special actions, an escalation's options) — so the
 * two read alike.
 */
export function troubleLines(one: TroubleWire): string[] {
	const together = heldTogether(one);
	const how = [
		one.ranOut === true ? RAN_OUT : undefined,
		one.blocking
			? together === undefined
				? "blocking: タスクを止めている"
				: `blocking: 同じ原因で ${together.map(taskMark).join(", ")} を止めている`
			: one.about === undefined
				? "separate"
				: `separate, from ${taskMark(one.about)}`,
	].filter((part) => part !== undefined);
	const actions = troubleButtons(one).map((button) => TROUBLE_BUTTONS[button]);
	return [
		raisedLine(troubleRef(one.id), one.title, troubleStateWord(one)),
		originLine(one.origin, how.join(", ")),
		...(one.revised ?? []).map(
			(each) => `revised: by ${each.by}, ${dateTime(each.at)}`,
		),
		`--- the report, ${dateTime(one.at)}`,
		troubleText(one),
		`actions: ${actions.map((action) => JSON.stringify(action)).join(", ")}`,
	];
}

/** A trouble of the task that ended, as `task show` prints it: how and when, in a line. */
export function pastTroubleLine(one: PastTroubleWire): string {
	return `${raisedLine(troubleRef(one.id), one.title, one.how)} ${dateTime(one.at)}: ${TROUBLE_ENDED[one.how]}${one.reason === undefined ? "" : `: ${one.reason}`}`;
}
