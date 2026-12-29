/**
 * What a text the CLI put in the conversation is: a person's or the model's
 * words, or one of the elements the CLI writes its own business in (a task that
 * ended, a command it ran, a teammate's message).
 */

import { withoutEscapes } from "../../../../model/terminalEscapes.js";
import { isRecord } from "../../../../model/record.js";
import type { UserBlock, TeamSignal } from "./decode.js";
import { taskEvent } from "./taskEvents.js";

/** What each task notification of a text opens with. */
export const TASK_NOTIFICATION_TAG = "<task-notification>";

const OPENS_WITH_ONE = new RegExp(
	`^\\s*(?:<system-reminder>[\\s\\S]*?)?${TASK_NOTIFICATION_TAG}`,
	"u",
);

/** Whether a text is task notifications: it opens with one, bare or in a system reminder. */
export function isTaskNotificationText(text: string): boolean {
	return OPENS_WITH_ONE.test(text);
}

const TASK_NOTIFICATION = new RegExp(
	`${TASK_NOTIFICATION_TAG}([\\s\\S]*?)</task-notification>`,
	"gu",
);

/**
 * A text the CLI put in the conversation. One made of `<task-notification>`
 * elements is not anybody's words: it is how the CLI tells the model that a
 * background task ended (a session file records it so), and each element is
 * that task's end. Whatever wraps them (a system reminder) is the model's
 * reading aid, not something to draw.
 */
export function textBlock(text: string): UserBlock[] {
	const command = commandBlock(text);
	if (command !== undefined) return command;
	if (/^\s*<teammate-message[\s>]/u.test(text)) return teammateMessages(text);
	if (!isTaskNotificationText(text)) return [{ kind: "text", text }];
	const notifications = [...text.matchAll(TASK_NOTIFICATION)].map(
		([, body]): UserBlock => ({
			kind: "task_notification",
			event: {
				...taskEvent("task_notification", {
					task_id: notificationField(body!, "task-id") ?? null,
					tool_use_id: notificationField(body!, "tool-use-id") ?? null,
					status: notificationField(body!, "status") ?? null,
					summary: notificationField(body!, "summary") ?? null,
				}),
				raw: { text },
			},
		}),
	);
	return notifications;
}

/**
 * A text the CLI wrote of a command it ran itself, as the session file
 * records it: the command (`<command-name>` and `<command-args>`, or a
 * shell-mode `<bash-input>`), what it printed (`<local-command-stdout>` /
 * `-stderr`, `<bash-stdout>` / `-stderr`), or the caveat it puts before
 * them, which is for the model and is not drawn.
 */
function commandBlock(text: string): UserBlock[] | undefined {
	const opening = /^\s*<([a-z-]+)>/u.exec(text)?.[1];
	switch (opening) {
		case "local-command-caveat":
			return [];
		case "command-name":
		case "command-message": {
			const name = notificationField(text, "command-name") ?? "";
			const args = (notificationField(text, "command-args") ?? "").trim();
			const line = name.startsWith("/") ? name : `/${name}`;
			return [
				{ kind: "command", line: args === "" ? line : `${line} ${args}` },
			];
		}
		case "bash-input":
			return [
				{
					kind: "command",
					line: `! ${notificationField(text, "bash-input") ?? ""}`,
				},
			];
		case "local-command-stdout":
		case "local-command-stderr":
		case "bash-stdout":
		case "bash-stderr": {
			const family = opening.startsWith("bash") ? "bash" : "local-command";
			const stdout = plain(notificationField(text, `${family}-stdout`));
			const stderr = plain(notificationField(text, `${family}-stderr`));
			return [
				{
					kind: "command_output",
					output: [stdout, stderr].filter((each) => each !== "").join("\n"),
					failed: stderr !== "",
				},
			];
		}
		default:
			return undefined;
	}
}

const TEAMMATE_MESSAGE =
	/<teammate-message([^>]*)>([\s\S]*?)<\/teammate-message>/gu;

/**
 * Messages from teammates, as the CLI hands them to the model: each in a
 * `<teammate-message teammate_id="…">` element, its body words or one of the
 * team protocol's JSON messages (which may have words after it).
 */
function teammateMessages(text: string): UserBlock[] {
	return [...text.matchAll(TEAMMATE_MESSAGE)].map(([, attributes, body]) => {
		const from = /teammate_id="([^"]*)"/u.exec(attributes!)?.[1] ?? "";
		const words = body!.trim();
		return {
			kind: "teammate_message",
			from,
			text: words,
			signal: teamSignal(words),
		};
	});
}

function teamSignal(words: string): TeamSignal | undefined {
	if (!words.startsWith("{")) return undefined;
	const firstLine = words.split("\n", 1)[0]!;
	let value: unknown;
	try {
		value = JSON.parse(words);
	} catch {
		try {
			value = JSON.parse(firstLine);
		} catch {
			// Words that open with a brace and are not the protocol's JSON:
			// they are words, drawn as such.
			return undefined;
		}
	}
	if (!isRecord(value)) return undefined;
	const { type, failureReason } = value as Record<string, unknown>;
	if (typeof type !== "string") return undefined;
	return {
		type,
		failure:
			typeof failureReason === "string" && failureReason !== ""
				? failureReason
				: undefined,
	};
}

/** A command's printout without the terminal's colours. */
function plain(text: string | undefined): string {
	return withoutEscapes(text ?? "").trim();
}

/** The first `<name>` of a notification, as written (the CLI escapes nothing it would need undone here). */
function notificationField(body: string, name: string): string | undefined {
	const start = body.indexOf(`<${name}>`);
	if (start < 0) return undefined;
	const from = start + name.length + 2;
	const end = body.indexOf(`</${name}>`, from);
	return end < 0 ? undefined : body.slice(from, end);
}
