/**
 * What a record of a session file says in the conversation, and whose it is:
 * one reading for the history, a session's preview and its title.
 */

import { asRecord } from "../../../../model/record.js";
import {
	isTaskNotificationText,
	TASK_NOTIFICATION_TAG,
	textBlock,
} from "./cliText.js";
import type { PreviewLine } from "../../../../model/pastSession.js";

type SessionRecord = Readonly<Record<string, unknown>>;

/** A message of the main conversation, as a record of the file holds it. */
export interface RecordedMessage {
	/** `task`: the CLI telling the model that a background task ended. */
	readonly who: "person" | "agent" | "task";
	/** As the file has it: a text, or blocks. */
	readonly content: unknown;
	/** The text of it, its blocks one per line; empty for one that has none (a tool's result). */
	readonly text: string;
}

/**
 * The message `record` is, if it is one of the main conversation: not a
 * subagent's, not a line the CLI wrote for the model, not a compaction's
 * summary. A message the CLI took in while a turn ran (`queued_command`) is
 * like any other.
 */
export function recordedMessage(
	record: SessionRecord,
): RecordedMessage | undefined {
	if (record["isSidechain"] === true) return undefined;
	const { type } = record;
	const attachment = fieldsOf(record["attachment"]);
	const queued =
		type === "attachment" && attachment["type"] === "queued_command";
	if (type !== "user" && type !== "assistant" && !queued) return undefined;
	const content = queued
		? attachment["prompt"]
		: fieldsOf(record["message"])["content"];
	const text = textOf(content);
	if (type !== "assistant" && isTaskNotificationText(text))
		return { who: "task", content, text };
	if (record["isMeta"] === true || record["isCompactSummary"] === true)
		return undefined;
	return { who: type === "assistant" ? "agent" : "person", content, text };
}

/**
 * The same of a line of the file nobody has parsed, as awk's condition: a
 * `user` record, less those that plainly are nobody's words. It only passes
 * over: who speaks in a line it takes is `recordedMessage`'s to say, so it may
 * take more of them than that does and never less (`spoken.test.ts`). It is
 * there so that a file of tens of megabytes is not parsed for its first
 * message.
 */
export const MAY_BE_SPOKEN_AWK = [
	`/"type":"user"/`,
	`!/"tool_use_id"/`,
	`!/"isMeta":true/`,
	`!/"isSidechain":true/`,
	`!/"isCompactSummary":true/`,
	`!/"content":("|[[][{]"type":"text","text":")${TASK_NOTIFICATION_TAG}/`,
].join(" && ");

/** What somebody said in a record, in words: a command the person ran is its line, as they typed it. */
export function recordedWords(record: SessionRecord): PreviewLine | undefined {
	const message = recordedMessage(record);
	if (message === undefined || message.who === "task") return undefined;
	const { who: role } = message;
	const text =
		role === "agent"
			? message.text
			: textBlock(message.text)
					.flatMap((block) =>
						block.kind === "text"
							? [block.text]
							: block.kind === "command"
								? [block.line]
								: [],
					)
					.join("\n");
	return text.trim() === "" ? undefined : { role, text };
}

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map(fieldsOf)
		.flatMap(({ type, text }) =>
			type === "text" && typeof text === "string" ? [text] : [],
		)
		.join("\n");
}

function fieldsOf(value: unknown): SessionRecord {
	return asRecord(value) ?? {};
}
