/**
 * A conversation as `agent read` shows it, and what of it a reader is owed.
 */

import { grouped } from "../../../../model/amounts.js";
import {
	answerLine,
	persistedNote,
	saidIn,
	callTitleText,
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

/** The entries after `cursor`; a cursor that is gone (a rewind, a compaction) leaves them all. */
export function entriesAfter(
	entries: readonly TranscriptEntry[],
	cursor: string | undefined,
): readonly TranscriptEntry[] {
	if (cursor === undefined) return entries;
	const at = entries.findIndex((entry) => entry.id === cursor);
	return at < 0 ? entries : entries.slice(at + 1);
}

/** What a reader that has read up to `cursor` is owed. */
export function unreadOutput(
	entries: readonly TranscriptEntry[],
	cursor: string | undefined,
): readonly TranscriptEntry[] {
	return entriesAfter(entries, cursor).filter(isAgentOutput);
}

export function clip(text: string): string {
	return cutTo(text.trim(), READ_ITEM_CHARS);
}

/**
 * One entry as `agent read` shows it. `text` is its line: clipped, unless
 * `full`, and then saying so and how to read it whole (`--entry`); `json`
 * is the same without that note. `length` is the whole text's, in
 * characters, and `truncated` whether `text` is less than it.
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
	if (full) return { text: whole, json: whole, truncated: false, length };
	const short = entryText(entry, false) ?? "";
	if (short === whole)
		return { text: whole, json: whole, truncated: false, length };
	return {
		text: `${short} (省略。全 ${grouped(length)} 文字: devhub --tell agent read ${agentId} --entry ${entry.id})`,
		json: short,
		truncated: true,
		length,
	};
}

/** A tool's output as text: what it printed, said once each. */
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

/** An entry's text: clipped, or (`whole`) all of it, a tool's output too. */
function entryText(entry: TranscriptEntry, whole: boolean): string | undefined {
	const cut = whole ? (text: string) => text.trim() : clip;
	switch (entry.kind) {
		case "user":
			return `> ${cut(entry.text)}`;
		case "answer":
			return `> (answered) ${entry.answers.map(answerLine).join("; ")}`;
		case "command":
			return `$ ${entry.line ?? ""}${entry.output === undefined ? "" : `\n${cut(entry.output)}`}`;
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
