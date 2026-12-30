/**
 * A conversation as `agent read` shows it, and what of it a reader is owed.
 */

import type { TellAgentStatus } from "./agent.js";
import { grouped } from "../../../../model/amounts.js";
import {
	answerLine,
	persistedNote,
	saidIn,
	callTitleText,
	commandPrinted,
} from "../../../../model/conversation.js";
import type { AgentId } from "../../../../model/ids.js";
import { cutTo } from "../../../../model/cutText.js";
import type {
	ToolOutput,
	TranscriptEntry,
} from "../../../../model/conversation.js";
import { READ_ITEM_CHARS } from "../../../../model/verbCards.js";

/** Output a reader is owed: what the Agent did, not what it was told. */
export function isAgentOutput(entry: TranscriptEntry): boolean {
	return entry.kind !== "user" && entry.kind !== "answer";
}

/** Undefined: `cursor` is gone (a rewind, a compaction). */
export function startAfter(
	entries: readonly TranscriptEntry[],
	cursor: string,
): number | undefined {
	const at = entries.findIndex((entry) => entry.id === cursor);
	return at < 0 ? undefined : at + 1;
}

/** A `cursor` that is gone leaves them all. */
function entriesAfter(
	entries: readonly TranscriptEntry[],
	cursor: string | undefined,
): readonly TranscriptEntry[] {
	if (cursor === undefined) return entries;
	return entries.slice(startAfter(entries, cursor));
}

export function unreadSpan(
	entries: readonly TranscriptEntry[],
	cursor: string | undefined,
): NonNullable<TellAgentStatus["unread"]> {
	return {
		entries: unreadOutput(entries, cursor).length,
		since: cursor ?? null,
		cursor: entries.at(-1)?.id ?? null,
	};
}

function unreadOutput(
	entries: readonly TranscriptEntry[],
	cursor: string | undefined,
): readonly TranscriptEntry[] {
	return entriesAfter(entries, cursor).filter(isAgentOutput);
}

export function clip(text: string): string {
	return cutTo(text.trim(), READ_ITEM_CHARS);
}

/**
 * `text`, when clipped, says so and how to read it whole (`--entry`); `json` is
 * the same without that note. `length` is the whole text's, in characters.
 */
export function entryView(
	entry: TranscriptEntry,
	full: boolean,
	agentId: AgentId,
):
	| {
			readonly text: string;
			readonly json: string;
			readonly truncated: boolean;
			readonly length: number;
	  }
	| undefined {
	const whole = entryText(entry, true);
	if (whole === undefined) return undefined;
	const length = [...whole].length;
	const short = full ? whole : (entryText(entry, false) ?? "");
	if (short === whole)
		return { text: whole, json: whole, truncated: false, length };
	return {
		text: `${short} (省略。全 ${grouped(length)} 文字: devhub --tell agent read ${agentId} --entry ${entry.id})`,
		json: short,
		truncated: true,
		length,
	};
}

function toolOutputText(output: ToolOutput | undefined): string {
	if (output === undefined) return "";
	return output
		.map((part) => {
			switch (part.kind) {
				case "text":
					return part.text;
				case "image":
					return "[image]";
				case "reference":
					return `[tool ${part.name}]`;
				case "command":
					return [
						part.output,
						part.stderr === undefined || part.stderr.length === 0
							? undefined
							: `[stderr]\n${part.stderr}`,
						part.interrupted
							? "[interrupted]"
							: part.exitCode === undefined
								? undefined
								: `[exit ${String(part.exitCode)}]`,
					]
						.filter((piece) => piece !== undefined)
						.join("\n");
				case "persisted": {
					const { note, path } = persistedNote(part);
					return `${part.preview}\n[${path === undefined ? note : `${note} ${path}`}]`;
				}
			}
		})
		.join("\n")
		.trim();
}

function entryText(entry: TranscriptEntry, whole: boolean): string | undefined {
	const cut = whole ? (text: string) => text.trim() : clip;
	switch (entry.kind) {
		case "user":
			return `> ${cut(entry.text)}`;
		case "answer":
			return `> (answered) ${entry.answers.map(answerLine).join("; ")}`;
		case "command": {
			const printed = commandPrinted(entry);
			return `$ ${entry.line ?? ""}${printed === undefined ? "" : `\n${cut(printed)}`}`;
		}
		case "assistant": {
			const text = saidIn(entry);
			return text === "" ? undefined : cut(text);
		}
		case "tool": {
			const line = `[${entry.tool}] ${cut(callTitleText(entry.title))} (${entry.status})`;
			const output = toolOutputText(entry.output);
			return whole && output.length > 0 ? `${line}\n${output}` : line;
		}
		case "notice":
			return `! ${cut(entry.text)}`;
		case "compaction":
			return "-- compacted --";
		case "turn-end":
			return `-- turn ${entry.outcome}${entry.detail === undefined ? "" : `: ${cut(entry.detail)}`} --`;
	}
}
