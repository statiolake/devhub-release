import { nextMoment } from "../../model/waiting.testKit.js";
import type { Clock } from "../../model/clock.js";
import type { QuickPickRequestWire } from "../../ipc/quickPick.js";
import type { PersonsAct } from "./personsAct.js";
import { Questions, type QuestionWindow } from "./questions.js";

export const anAct = (theirs = true): PersonsAct => ({
	theirs: () => theirs,
	answered: () => undefined,
});

/**
 * What the person does with each question they see, as the quick pick says it
 * (the row's index, the text typed, -1 to close it); absent, nothing is ever
 * answered there.
 */
export function questionsFor(
	answer?: (question: QuickPickRequestWire) => Promise<number | string>,
	clock?: Clock,
) {
	/** As the window drew each, the rows that came later too. */
	const drawn: (QuickPickRequestWire & {
		rows: QuickPickRequestWire["rows"];
	})[] = [];
	const own: boolean[] = [];
	let taken = 0;
	const again: string[] = [];
	const window: QuestionWindow = {
		act: () => anAct(),
		ask: (request, act) => {
			own.push(act?.theirs() ?? false);
			const one = { ...request };
			drawn.push(one);
			return {
				id: String(drawn.length - 1),
				answer:
					answer === undefined
						? new Promise(() => undefined)
						: nextMoment().then(() => answer(one)),
			};
		},
		withdraw: () => {
			taken += 1;
		},
		again: (id) => {
			again.push(id);
		},
		updateModal: (id, { kind: _kind, ...request }) => {
			drawn[Number(id)]!.rows = request.rows;
		},
	};
	return {
		questions: new Questions({
			window: () => window,
			...(clock === undefined ? {} : { clock }),
		}),
		drawn,
		/** For each of `drawn`, whether it is of the person's own act. */
		own,
		/** How many questions were taken off the window. */
		taken: () => taken,
		/** By index in `drawn`. */
		again,
	};
}
