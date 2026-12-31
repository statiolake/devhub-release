/**
 * The Codex adapter driven the way the conversation drives it: each line it
 * writes goes back through `sent` once written.
 */

import { textOrJson } from "../../../../model/jsonValue.js";
import { follow, printedLines, recordedLines } from "../recorded.testKit.js";
import { sessionId } from "../../../../model/ids.js";
import { readFileSync } from "node:fs";
import { CodexAdapter, type CodexAdapterOptions } from "./adapter.js";
import type { AdapterStep, ConversationCommand } from "../protocolAdapter.js";
import { applyEvent } from "../../../../model/transcriptFold.js";
import { childrenOf } from "../../../../model/conversationReadings.js";
import {
	EMPTY_TRANSCRIPT,
	entryId,
	type ConversationEvent,
	type Transcript,
	type TranscriptEntry,
	callTitleText,
} from "../../../../model/conversation.js";
import { aSend } from "../commands.testKit.js";

export const MAIN = sessionId("00000000-0000-7000-8000-00000000000a");
export const CHILD = "00000000-0000-7000-8000-00000000000b";
export const CWD = "/home/testuser/project";

export function fixture(name: string): string[] {
	return printedLines(
		readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"),
	);
}

export const OPTIONS: CodexAdapterOptions = {
	clientVersion: "0.1.0",
	cwd: CWD,
	resumeThreadId: undefined,
};

export class Harness {
	readonly adapter: CodexAdapter;
	transcript: Transcript = EMPTY_TRANSCRIPT;
	readonly written: string[] = [];
	readonly received: string[] = [];
	/** Every line either way, in the order it went: what a journal read back holds. */
	readonly lines: { readonly sent: boolean; readonly line: string }[] = [];
	readonly events: ConversationEvent[] = [];

	constructor(options: CodexAdapterOptions = OPTIONS) {
		this.adapter = new CodexAdapter(options);
	}

	private fold(step: AdapterStep): AdapterStep {
		for (const event of step.events) {
			this.transcript = applyEvent(this.transcript, event);
			this.events.push(event);
		}
		for (const line of step.replies) this.write(line);
		return step;
	}

	private write(line: string): void {
		this.written.push(line);
		this.lines.push({ sent: true, line });
		this.fold(this.adapter.sent(line));
	}

	start(): void {
		for (const line of this.adapter.opening()) this.write(line);
	}

	receive(line: string | object): AdapterStep {
		const text = textOrJson(line);
		this.received.push(text);
		this.lines.push({ sent: false, line: text });
		return this.fold(this.adapter.received(text));
	}

	command(command: ConversationCommand): void {
		for (const line of this.adapter.encode(command)) this.write(line);
	}

	rewind(message: string): void {
		const plan = this.adapter.rewind(entryId(message));
		if (plan.kind !== "write")
			throw new Error(`Codex planned a ${plan.kind} for a rewind`);
		for (const line of plan.lines) this.write(line);
	}

	configure(which: "model" | "effort" | "mode", id: string): void {
		this.fold(this.adapter.configure(which, id));
	}

	writesSince(from: number): unknown[] {
		return this.written.slice(from).map((line) => JSON.parse(line) as unknown);
	}

	lastWrite(): unknown {
		return JSON.parse(this.written.at(-1)!) as unknown;
	}

	entry(id: string): TranscriptEntry {
		const found = this.transcript.entries.find((entry) => entry.id === id);
		if (found === undefined) throw new Error(`no entry ${id}`);
		return found;
	}
}

/** A conversation app-server has greeted and told who is signed in: its thread is asked for, and not answered. */
export function askingForThread(options?: CodexAdapterOptions): Harness {
	const harness = new Harness(options);
	harness.start();
	for (const line of fixture("handshake.handwritten.ndjson").slice(0, 2))
		harness.receive(line);
	return harness;
}

/**
 * `live` read back from its journals by a DevHub started anew: what was
 * written first, then what came, so that whatever it writes it writes again.
 */
export function replayOf(live: Harness): Harness {
	const replayed = new Harness();
	for (const line of live.written)
		for (const event of replayed.adapter.sent(line).events)
			replayed.transcript = applyEvent(replayed.transcript, event);
	for (const line of live.received) replayed.receive(line);
	return replayed;
}

/** A conversation past its handshake, ready for a first turn. */
export function ready(options?: CodexAdapterOptions): Harness {
	const harness = new Harness(options);
	harness.start();
	for (const line of fixture("handshake.handwritten.ndjson"))
		harness.receive(line);
	return harness;
}

/** One line per entry, indented under its parent: what the transcript says, readably. */
export function outline(
	transcript: Transcript,
	parent: string | null = null,
	depth = 0,
): string[] {
	return childrenOf(
		transcript,
		parent === null ? null : entryId(parent),
	).flatMap((entry) => {
		const pad = "  ".repeat(depth);
		let line: string;
		switch (entry.kind) {
			case "user":
				line = `user(${entry.origin}): ${entry.text}`;
				break;
			case "answer":
				line = `answer: ${entry.answers
					.map(
						(each) =>
							`${each.header}=${each.secret ? "(secret)" : [...each.chosen, ...(each.written === undefined ? [] : [`"${each.written}"`])].join("|")}`,
					)
					.join(", ")}`;
				break;
			case "assistant":
				line = `assistant${entry.streaming ? "(streaming)" : ""}: ${entry.blocks
					.map((block) =>
						block.kind === "text"
							? block.markdown
							: block.kind === "thinking"
								? `[thinking] ${block.text}`
								: `[plan] ${block.steps.map((step) => `${step.text}=${step.status}`).join(", ")}`,
					)
					.join(" | ")}`;
				break;
			case "tool":
				line = `tool ${entry.tool} "${callTitleText(entry.title)}" ${entry.status}${
					entry.change !== undefined
						? ` -> ${entry.change.map((file) => file.path).join(",")}`
						: entry.output === undefined
							? ""
							: ` -> ${entry.output
									.map((part) =>
										JSON.stringify(
											part.kind === "command"
												? part.output
												: part.kind === "text"
													? part.text
													: part.kind,
										),
									)
									.join(" + ")}`
				}${entry.spawns === undefined ? "" : ` spawns ${entry.spawns.label}/${entry.spawns.state}`}`;
				break;
			case "notice":
				// The sentence, then what the program said of it (the detail's
				// account, without the event).
				line = `notice(${entry.level}): ${entry.text}${entry.quoted === undefined ? "" : ` ❝${entry.quoted}❞`}${entry.detail === undefined || entry.detail.startsWith("{") ? "" : ` ⟦${entry.detail.split("\n\n{")[0]!}⟧`}`;
				break;
			case "command":
				line = `command: ${entry.line ?? ""} -> ${entry.output ?? ""}`;
				break;
			case "compaction":
				line = `compaction ${entry.trigger ?? "-"}`;
				break;
			case "turn-end":
				line = `turn-end ${entry.outcome} ${entry.durationMs ?? "-"}ms`;
				break;
		}
		return [`${pad}${line}`, ...outline(transcript, entry.id, depth + 1)];
	});
}

/**
 * Real app-server sessions, scrubbed (see each capture's header): the lines
 * it printed and the lines DevHub wrote, in the order they happened. Where
 * they and the hand-written fixtures disagree, the captures are right.
 */
export function played(
	name: string,
	adapter = new CodexAdapter(OPTIONS),
): CodexAdapter {
	const text = readFileSync(
		new URL(`./fixtures/${name}`, import.meta.url),
		"utf8",
	);
	return follow(adapter, recordedLines(text));
}

/** A thread past one whole turn, "go", with both approvals accepted. */
export function oneTurn(): Harness {
	const harness = ready();
	harness.command(aSend("go"));
	for (const line of fixture("turn.handwritten.ndjson")) {
		for (const event of harness.receive(line).events) {
			if (event.kind === "request-opened") {
				harness.command({
					kind: "answer",
					requestId: event.request.id,
					answer: { kind: "choice", choiceId: "accept", text: undefined },
				});
			}
		}
	}
	return harness;
}

/** A turn as the App Server writes it, under way and with nothing in it. */
export const aCodexTurn = (
	id: string,
	over: Readonly<Record<string, unknown>> = {},
) => ({
	id,
	items: [],
	itemsView: "full",
	status: "inProgress",
	error: null,
	startedAt: null,
	completedAt: null,
	durationMs: null,
	...over,
});
