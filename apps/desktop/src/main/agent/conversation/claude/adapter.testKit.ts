import { claudeLines } from "../recorded.testKit.js";
import { type RecordedLine } from "../recorded.testKit.js";
import {
	claudeInit,
	claudeEcho,
	claudeMessage,
	claudeResult,
} from "../claudeCli.testKit.js";
import { claudeHistoryLines } from "./history.js";
/**
 * Claude's stream-json as its adapter's tests write it: single lines around a
 * state built from them, and whole turns from the fixtures.
 */

import { sessionId } from "../../../../model/ids.js";
import { expect } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { ClaudeAdapter } from "./adapter.js";
import type { ConversationCommand } from "../protocolAdapter.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import type {
	ConversationEvent,
	TranscriptEntry,
} from "../../../../model/conversation.js";
import { aSend } from "../commands.testKit.js";

export const FIXTURES = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"fixtures",
);

/** A fixture's lines, as a conversation reads its journal's. */
export function fixture(name: string): readonly RecordedLine[] {
	return claudeLines(readFileSync(join(FIXTURES, name), "utf8"));
}

export function play(
	adapter: ClaudeAdapter,
	lines: readonly RecordedLine[],
): ConversationEvent[] {
	const events: ConversationEvent[] = [];
	for (const { side, line } of lines) {
		const step = side === "sent" ? adapter.sent(line) : adapter.received(line);
		events.push(...step.events);
	}
	return events;
}

export function json(value: unknown): string {
	return JSON.stringify(value);
}

/** Choose a setting, and write whatever lines it takes, as the caller does. */
export function configure(
	adapter: ClaudeAdapter,
	which: "model" | "effort" | "mode",
	id: string,
): readonly string[] {
	const step = adapter.configure(which, id);
	for (const line of step.replies) adapter.sent(line);
	return step.replies;
}

/** Send what `encode` makes of a command, as the caller does once the write succeeds. */
export function perform(
	adapter: ClaudeAdapter,
	command: ConversationCommand,
): readonly string[] {
	const lines = adapter.encode(command);
	for (const line of lines) adapter.sent(line);
	return lines;
}

export function entry(adapter: ClaudeAdapter, id: string): TranscriptEntry {
	const found = adapter.transcript.entries.find((each) => each.id === id);
	if (found === undefined) {
		throw new Error(
			`no entry ${id}; have ${adapter.transcript.entries.map((each) => each.id).join(", ")}`,
		);
	}
	return found;
}

export const SESSION = sessionId("00000000-0000-4000-8000-000000000009");

export function init(fields: Record<string, unknown> = {}): string {
	return json({
		...claudeInit("2.1.0"),
		session_id: SESSION,
		cwd: "/home/testuser/project",
		slash_commands: [
			"review",
			"model",
			"effort",
			"permissions",
			"login",
			"logout",
		],
		...fields,
	});
}

export function echo(content: unknown, uuid: string): string {
	return json({ ...claudeEcho(content, uuid), session_id: SESSION });
}

export function assistantLine(
	messageId: string,
	content: unknown[],
	parent: string | null = null,
	extra: Record<string, unknown> = {},
): string {
	return json({
		...claudeMessage(messageId, content, { parent }),
		session_id: SESSION,
		...extra,
	});
}

export function toolUse(
	id: string,
	name: string,
	input: Record<string, unknown>,
): unknown {
	return { type: "tool_use", id, name, input };
}

/** What a tool gave back: `content` as the model reads it, and with `account` the tool's own of it. */
export function toolResult(
	toolUseId: string,
	content: unknown,
	{
		isError = false,
		account,
		parent = null,
	}: {
		readonly isError?: boolean;
		readonly account?: unknown;
		readonly parent?: string | null;
	} = {},
): string {
	return json({
		type: "user",
		message: {
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: toolUseId,
					content,
					is_error: isError,
				},
			],
		},
		parent_tool_use_id: parent,
		session_id: SESSION,
		...(account === undefined ? {} : { tool_use_result: account }),
	});
}

export function stream(event: unknown, parent: string | null = null): string {
	return json({
		type: "stream_event",
		event,
		parent_tool_use_id: parent,
		session_id: SESSION,
	});
}

export function canUseTool(
	id: string,
	request: Record<string, unknown>,
): string {
	return json({
		type: "control_request",
		request_id: id,
		request: { subtype: "can_use_tool", ...request },
	});
}

export function result(fields: Record<string, unknown> = {}): string {
	return json({
		...claudeResult(),
		session_id: SESSION,
		total_cost_usd: 0.5,
		usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 },
		...fields,
	});
}

/** An adapter past the handshake, in a turn started by "go". */
export function inTurn(): ClaudeAdapter {
	const adapter = new ClaudeAdapter("boot");
	adapter.received(init());
	perform(adapter, aSend("go"));
	adapter.received(echo("go", "u-go"));
	return adapter;
}

/** The transcript's "DevHub could not follow" warnings: one per kind of oddity. */
export function skippedLines(adapter: ClaudeAdapter): string[] {
	return adapter.transcript.entries.flatMap((each) =>
		each.kind === "notice" && noticeAccount(each).includes("could not follow")
			? [noticeAccount(each)]
			: [],
	);
}

/** The adapter still takes lines, and a turn still ends, after an oddity. */
export function stillGoesOn(adapter: ClaudeAdapter): void {
	adapter.received(result());
	expect(adapter.transcript.state).toMatchObject({
		kind: "ready",
		turn: "none",
	});
	expect(adapter.transcript.entries.at(-1)).toMatchObject({
		kind: "turn-end",
		outcome: "completed",
	});
}

/** `inTurn`, with a Bash call whose permission request `perm` is pending. */
export function askingForBash(): ClaudeAdapter {
	const adapter = inTurn();
	adapter.received(
		assistantLine("msg_1", [
			toolUse("toolu_1", "Bash", { command: "rm -rf build" }),
		]),
	);
	adapter.received(
		canUseTool("perm", {
			tool_name: "Bash",
			input: { command: "rm -rf build" },
			tool_use_id: "toolu_1",
			decision_reason: "rm is not in the allow list",
			permission_suggestions: [
				{
					type: "addRules",
					rules: [{ toolName: "Bash", ruleContent: "rm -rf build" }],
					behavior: "allow",
					destination: "localSettings",
				},
				{ type: "setMode", mode: "acceptEdits", destination: "session" },
			],
		}),
	);
	return adapter;
}

/**
 * The lines `history.ts` makes of the hand-written session file
 * (`claude-session-file.handwritten.jsonl`), put before the CLI's own.
 */
export function resumed(name: string): ClaudeAdapter {
	const adapter = new ClaudeAdapter("boot");
	const file = readFileSync(join(FIXTURES, name), "utf8");
	for (const line of claudeHistoryLines(SESSION, file)) adapter.received(line);
	return adapter;
}

/** Claude's answer to the control request `request`: done, with `response`. */
export const controlAnswer = (request: string, response?: unknown): string =>
	json({
		type: "control_response",
		response: { subtype: "success", request_id: request, response },
	});

/** Gives `adapter` a line of the session's file, as DevHub reads it back. */
export const historyOf =
	(adapter: ClaudeAdapter) =>
	(record: Record<string, unknown>): ReturnType<ClaudeAdapter["received"]> =>
		adapter.received(json({ type: "devhub_history", record }));

/** A `system` line of the session's, of `subtype`. */
export const systemLine = (
	subtype: string,
	fields: Record<string, unknown> = {},
): string => json({ type: "system", subtype, session_id: SESSION, ...fields });
