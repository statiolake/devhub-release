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
import { OldJournal } from "../oldJournal.js";
import type { ConversationCommand } from "../protocolAdapter.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import type {
	ConversationEvent,
	TranscriptEntry,
} from "../../../../model/conversation.js";

export const FIXTURES = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"fixtures",
);

interface FixtureLine {
	readonly side: "sent" | "received";
	readonly line: string;
}

/** A fixture's lines, read as a conversation reads its journal's (`OldJournal`): some are captures of an earlier DevHub. */
export function fixture(name: string): readonly FixtureLine[] {
	const journal = new OldJournal();
	return readFileSync(join(FIXTURES, name), "utf8")
		.split("\n")
		.filter((text) => text !== "" && !text.startsWith("#"))
		.map((text) => {
			if (text.startsWith("> "))
				return { side: "sent", line: journal.sent(text.slice(2)) };
			if (text.startsWith("< "))
				return { side: "received", line: journal.received(text.slice(2)) };
			throw new Error(
				`fixture ${name} has a line that is neither "> " nor "< ": ${text}`,
			);
		});
}

export function play(
	adapter: ClaudeAdapter,
	lines: readonly FixtureLine[],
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
		type: "system",
		subtype: "init",
		session_id: SESSION,
		cwd: "/home/testuser/project",
		model: "claude-sonnet-5",
		permissionMode: "default",
		slash_commands: [
			"review",
			"model",
			"effort",
			"permissions",
			"login",
			"logout",
		],
		claude_code_version: "2.1.0",
		...fields,
	});
}

export function echo(text: string, uuid: string): string {
	return json({
		type: "user",
		message: { role: "user", content: text },
		parent_tool_use_id: null,
		session_id: SESSION,
		uuid,
	});
}

export function assistantLine(
	messageId: string,
	content: unknown[],
	parent: string | null = null,
	extra: Record<string, unknown> = {},
): string {
	return json({
		type: "assistant",
		message: { id: messageId, role: "assistant", content },
		parent_tool_use_id: parent,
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

export function toolResult(
	toolUseId: string,
	content: string,
	isError = false,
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
		parent_tool_use_id: null,
		session_id: SESSION,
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
		type: "result",
		subtype: "success",
		is_error: false,
		duration_ms: 100,
		result: "done",
		session_id: SESSION,
		// Every result measured says it: a model's turn asks the model once or more.
		num_turns: 1,
		total_cost_usd: 0.5,
		usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 },
		...fields,
	});
}

/** An adapter past the handshake, in a turn started by "go". */
export function inTurn(): ClaudeAdapter {
	const adapter = new ClaudeAdapter("boot");
	adapter.received(init());
	perform(adapter, { kind: "send", text: "go", images: [], origin: "person" });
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
		phase: "ready",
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
