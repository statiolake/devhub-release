/**
 * The marks a host puts in the journal (`out`) between two CLIs of one
 * conversation, made and read here: how an adapter, live or replaying, learns
 * that the CLI after one is another, and on what. Every protocol has the same
 * ones; what each does at one is its adapter's. (DevHub's own words among
 * those written to a CLI are another file's: `ownLines.ts`. How a host ended
 * is `hostOver.ts`.)
 */

import { quotedStart } from "../../../model/programSaid.js";
import { devhubLine, lineTypeOf } from "./devhubLines.js";
import { type SessionId, sessionId } from "../../../model/ids.js";
import { entryId, type EntryId } from "../../../model/conversation.js";

export type JournalMark =
	/** The CLI was stopped and started again on the same session. */
	| { readonly type: "devhub_restart" }
	/** The CLI was started again on another session (`/resume`). */
	| { readonly type: "devhub_resume"; readonly session: SessionId }
	/**
	 * The CLI was started again on the session cut short before the message
	 * `from`. `fresh`: nothing comes before it, so there is nothing to keep and
	 * a new session is begun.
	 */
	| {
			readonly type: "devhub_rewind";
			readonly from: EntryId;
			readonly fresh: boolean;
	  }
	/** OpenCode's session was cut, as `session`: the line after a rewind that keeps something (`OPENCODE_FORK_SCRIPT`). */
	| { readonly type: "devhub_forked"; readonly session: SessionId }
	/** It could not be cut, and why. */
	| { readonly type: "devhub_fork_failed"; readonly reason: string };

/** A mark's line. */
export function markLine(mark: JournalMark): string {
	return devhubLine(mark);
}

export const RESTART_MARK = markLine({ type: "devhub_restart" });

export function resumeMark(session: SessionId): string {
	return markLine({ type: "devhub_resume", session });
}

export function rewindMark(from: EntryId, fresh: boolean): string {
	return markLine({ type: "devhub_rewind", from, fresh });
}

/** A mark that does not say what it is to: it is skipped, and said (`TranscriptWriter.read`). */
export class UnreadableMark extends Error {}

/** The mark `line` is, or undefined for one a CLI printed (or a line of DevHub's that is no mark). */
export function markOf(line: string): JournalMark | undefined {
	const type = lineTypeOf("mark", line);
	if (type === undefined) return undefined;
	let raw: Readonly<Record<string, unknown>>;
	try {
		raw = JSON.parse(line) as typeof raw;
	} catch {
		// Cut off, or run into what a CLI printed: the adapter says it cannot
		// read the line, as of any other.
		return undefined;
	}
	const word = (key: string): string => {
		const value = raw[key];
		if (typeof value !== "string")
			throw new UnreadableMark(
				`the journal's ${type} line has no ${key}: ${quotedStart(line)}`,
			);
		return value;
	};
	switch (type) {
		case "devhub_restart":
			return { type: "devhub_restart" };
		case "devhub_resume":
			return { type: "devhub_resume", session: sessionId(word("session")) };
		case "devhub_rewind":
			return {
				type: "devhub_rewind",
				from: entryId(word("from")),
				fresh: raw["fresh"] === true,
			};
		case "devhub_forked":
			return { type: "devhub_forked", session: sessionId(word("session")) };
		case "devhub_fork_failed":
			return { type: "devhub_fork_failed", reason: word("reason") };
	}
}
