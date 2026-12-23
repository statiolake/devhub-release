/** What a keeper is given in a test: its lines kept and its words said where the test looks. */

import { ConversationRefused } from "./failures.js";
import type { OwnWords, WrittenWords } from "./heldQueue.js";
import type { KeeperPorts } from "./keeper.js";
import type { OwnLine } from "./ownLines.js";

export function keeperPorts(
	given: Pick<KeeperPorts, "clock" | "transcript" | "show"> & {
		readonly live?: () => boolean;
		readonly free?: () => boolean;
		/** A line is in the journal. */
		readonly kept: (line: OwnLine) => void;
		/** Why one cannot be, if it cannot. */
		readonly keepFails?: () => Error | undefined;
		/** Words are written. */
		readonly said?: (said: WrittenWords) => void;
		/** Why they cannot be, if they cannot. */
		readonly sayFails?: () => string | undefined;
	},
): KeeperPorts {
	const saying: OwnWords[] = [];
	const say = (words: OwnWords) => {
		const over = (then: () => void) => {
			saying.splice(saying.indexOf(words), 1);
			then();
		};
		const why = given.sayFails?.();
		if (why !== undefined)
			return over(() => words.failed(new ConversationRefused(why)));
		const said = words.due() ? words.take() : undefined;
		if (said === undefined) return over(() => words.over(false));
		if (said.own !== undefined) given.kept(said.own);
		given.said?.(said);
		over(() => words.over(true));
	};
	return {
		clock: given.clock,
		transcript: given.transcript,
		show: given.show,
		live: given.live ?? (() => true),
		free: given.free ?? (() => true),
		keep: async (line) => {
			const failure = given.keepFails?.();
			if (failure !== undefined) throw failure;
			given.kept(line);
		},
		note: given.kept,
		say: (words) => {
			saying.push(words);
			// In a turn of its own, as the conversation writes them.
			queueMicrotask(() => say(words));
		},
		saying: () => saying.map((each) => each.origin),
	};
}
