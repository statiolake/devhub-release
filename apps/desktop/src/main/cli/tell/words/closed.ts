/**
 * One that has closed, shown (`task show`, `escalation show`).
 */

import {
	type Closed,
	closedKept,
	closedRecordLines,
} from "../../../../model/archive.js";
import type { TellAnswer } from "../ports.js";

export function closedAnswer(closed: Closed): TellAnswer {
	return {
		message: closedRecordLines(closed).join("\n"),
		data: closedKept(closed),
	};
}
