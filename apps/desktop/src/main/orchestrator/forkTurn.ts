/**
 * What a fork's own conversation says of its turn: over or not, with its
 * last words (`forkTurnOf`), and what it is doing now (`forkActivity`).
 */

import type { TranscriptEntry } from "../../model/conversation.js";
import { turnWordsAfter } from "../../model/turns.js";
import { accountAfter } from "../../model/devhubEscalation.js";

/** The most of a fork's activity a row shows. */
const ACTIVITY_MAX_CHARS = 80;

/**
 * What a fork is doing, off its transcript: the call of its own it is
 * running (a subagent's are its own business), else the last line it wrote.
 */
export function forkActivity(
	entries: readonly TranscriptEntry[],
): string | undefined {
	for (let at = entries.length - 1; at >= 0; at--) {
		const entry = entries[at]!;
		if ("parent" in entry && entry.parent !== null) continue;
		if (entry.kind === "tool")
			return entry.status === "running" ? cut(entry.title) : undefined;
		if (entry.kind === "assistant") {
			const line = entry.blocks
				.flatMap((block) => (block.kind === "text" ? [block.markdown] : []))
				.join("\n")
				.split("\n")
				.map((one) => one.trim())
				.findLast((one) => one.length > 0);
			if (line !== undefined) return cut(line);
		}
		if (entry.kind === "user") return undefined;
	}
	return undefined;
}

function cut(text: string): string {
	return text.length > ACTIVITY_MAX_CHARS
		? `${text.slice(0, ACTIVITY_MAX_CHARS - 1)}…`
		: text;
}

/**
 * A fork's turn on its delivery, as its conversation says it: not over
 * (nothing ended since its last message — it has not run it yet, or is at
 * it), or over, with its last words after that message (undefined: none).
 */
export interface ForkTurn {
	readonly over: boolean;
	/** Its last words after its message so far (undefined: none). */
	readonly text: string | undefined;
	/** What it did after its message so far (`accountAfter`; undefined: nothing). */
	readonly did?: string;
	/** The message its turn is on: its entry's id (undefined: none yet). */
	readonly asked?: string;
}

/**
 * The fork's turn from its transcript (`ForkTurn`): over once a turn ended
 * after its last top-level message (words, or a command line such as
 * `/make-progress …`) — the delivery, or what was added to it — and its words are the assistant's text after that message only, never
 * the router's conversation it was forked from.
 */
export function forkTurnOf(entries: readonly TranscriptEntry[]): ForkTurn {
	// Its message: words, or — `/make-progress …` — the command line the
	// CLI records it as. A session's past carries no turn's end (those are
	// the live stream's), so one after it is this fork's own.
	const asked = entries.findLastIndex(
		(entry) =>
			(entry.kind === "user" || entry.kind === "command") &&
			entry.parent === null,
	);
	if (asked < 0) return { over: false, text: undefined };
	const { over, text } = turnWordsAfter(entries, asked);
	const did = accountAfter(entries, asked);
	return {
		over,
		text,
		asked: entries[asked]!.id,
		...(did === undefined ? {} : { did }),
	};
}
