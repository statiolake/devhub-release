/**
 * Journals outlive the DevHub that wrote them: a line in a shape DevHub no
 * longer writes is turned into the one it does as it is read off the file, so
 * what reads journals knows one shape of each.
 */

import { entryId } from "../../../model/conversation.js";
import { UnnamedMessages } from "./claude/unnamedMessages.js";
import { markOf, rewindMark } from "./journalMarks.js";
import { ownLineText } from "./ownLines.js";

/*
 * Written out, not made from `devhubLines.ts`: what an earlier DevHub wrote
 * stays as it was, whatever a line is today.
 */

/** A rewind of Claude Code's named its message `message`, and not whether it was fresh. */
const OLD_REWIND = '{"type":"devhub_rewind","message":';

const OLD_LIMIT = '{"type":"devhub_limit","record":{"entry":';

function currentMark(line: string): string {
	if (!line.startsWith(OLD_REWIND)) return line;
	let old: { readonly message?: unknown };
	try {
		old = JSON.parse(line) as typeof old;
	} catch {
		// Cut off: read as any line that cannot be.
		return line;
	}
	return typeof old.message === "string"
		? rewindMark(entryId(old.message), false)
		: line;
}

/** One conversation's journal, read in its order: what DevHub wrote to the CLI and what the CLI printed. */
export class OldJournal {
	readonly #unnamed = new UnnamedMessages();
	/** How many decisions about a usage limit without a number were read. */
	#limits = 0;

	/** A line DevHub wrote to the CLI. */
	sent(line: string): string {
		return this.#unnamed.sent(line);
	}

	/**
	 * A line DevHub wrote for itself (`ownLines.ts`): what was decided about a
	 * usage limit's stop had no number, and the last of them stood.
	 */
	own(line: string): string {
		if (!line.startsWith(OLD_LIMIT)) return line;
		let old: { readonly record: { readonly entry: string } };
		try {
			old = JSON.parse(line) as typeof old;
		} catch {
			return line;
		}
		this.#limits += 1;
		return ownLineText({
			type: "devhub_limit",
			record: {
				n: this.#limits,
				stop: { ...old.record, entry: entryId(old.record.entry) },
			},
		});
	}

	/** A line of the journal itself. */
	received(line: string): string {
		const current = currentMark(line);
		if (isMark(current)) this.cliGone();
		return this.#unnamed.received(current);
	}

	/** The CLI that was read is gone: slept, ended, or replaced by the one after a mark. */
	cliGone(): void {
		this.#unnamed.gone();
	}
}

function isMark(line: string): boolean {
	try {
		return markOf(line) !== undefined;
	} catch {
		// The adapter says that it cannot be read.
		return false;
	}
}
