/**
 * What a Claude Code CLI prints that DevHub does not read, or cannot follow:
 * stepped past, and said once per kind.
 */

import { cutTo } from "../../../../model/cutText.js";
import { failureText } from "../../../../model/failure.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../../model/jsonValue.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import { ProtocolMismatch } from "../protocolAdapter.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { TranscriptInvariantError } from "../../../../model/transcriptFold.js";

/** A received line's `type` (and `subtype`), for the log; `(not JSON)` for a line that is not. */
function rawTypeOf(line: string): string {
	try {
		const value: unknown = JSON.parse(line);
		if (!isJsonObject(value)) return "(not an object)";
		const type = typeof value.type === "string" ? value.type : "(no type)";
		return typeof value.subtype === "string"
			? `${type}/${value.subtype}`
			: type;
	} catch {
		return "(not JSON)";
	}
}

/** A received line as the transcript attaches it: its JSON, or the text itself. */
function rawOf(line: string): JsonValue {
	try {
		return JSON.parse(line) as JsonValue;
	} catch {
		return cutTo(line, 4_000);
	}
}

export class OddLines {
	constructor(private readonly writer: TranscriptWriter) {}

	/**
	 * An event DevHub does not know, said once per kind of event, so a new
	 * event the CLI prints often is one line in the transcript, not a flood.
	 * What may have carried part of the conversation is a warning; a system
	 * event, the CLI's word beside the conversation, is information.
	 */
	unknown(key: string, raw: JsonObject): void {
		this.writer.noticeOnce(
			key,
			"warning",
			NOTICE_WORDS.unread(this.writer.agent),
			`${this.writer.program} printed a "${key}" event DevHub does not know`,
			raw,
		);
	}

	/**
	 * A line, or part of one, DevHub could not take, skipped. The events it
	 * produced before the failure stand (they are folded already), and the
	 * adapter goes on: half of one line's bookkeeping is a smaller harm than a
	 * conversation that takes nothing further. Every one is logged and
	 * counted, by the type of line and what was wrong with it
	 * (`TranscriptWriter.lost`).
	 */
	oddity(line: string, error: unknown): void {
		const type = rawTypeOf(line);
		const kind =
			error instanceof ProtocolMismatch
				? `mismatch at ${error.path.replace(/\[\d+\]/gu, "[]")}`
				: error instanceof TranscriptInvariantError
					? "transcript invariant"
					: error instanceof Error
						? error.name
						: "throw";
		this.writer.lost(
			`${type}/${kind}`,
			NOTICE_WORDS.skipped(this.writer.agent),
			`${this.writer.program} printed a "${type}" line DevHub could not follow (${failureText(error)}); DevHub skipped it`,
			rawOf(line),
			error instanceof ProtocolMismatch ||
				error instanceof TranscriptInvariantError ||
				!(error instanceof Error)
				? undefined
				: error.stack,
		);
	}

	/**
	 * A protocol oddity DevHub knows how to step past by itself: logged once
	 * per kind, and not said in the transcript — what follows draws fine.
	 */
	skipped(kind: string, detail: string): void {
		if (this.writer.times(`skipped:${kind}`) > 1) return;
		console.warn(
			`[devhub] ${this.writer.program}: protocol oddity (${kind}), stepped past: ${detail}`,
		);
	}
}
