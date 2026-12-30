import { failureText } from "../../../../model/failure.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
} from "../../../../model/jsonValue.js";
import { rawStart, type TranscriptWriter } from "../transcriptWriter.js";
import { ProtocolMismatch, refusedLine } from "../protocolAdapter.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { TranscriptInvariantError } from "../../../../model/transcriptFold.js";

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

function rawOf(line: string): JsonValue {
	try {
		return JSON.parse(line) as JsonValue;
	} catch {
		return rawStart(line);
	}
}

export class OddLines {
	constructor(private readonly writer: TranscriptWriter) {}

	/**
	 * Said once per kind of event, so a new event the CLI prints often is one line
	 * in the transcript, not a flood. A system event is said by
	 * `TranscriptWriter.undrawn` instead (`decode.ts`, "How strict").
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
	 * The events the line produced before the failure stand (they are folded
	 * already), and the adapter goes on: half of one line's bookkeeping is a
	 * smaller harm than a conversation that takes nothing further.
	 */
	oddity(line: string, error: unknown): void {
		const type = rawTypeOf(line);
		const kind =
			error instanceof ProtocolMismatch
				? `mismatch at ${error.path.kind()}`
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
			refusedLine(error) || !(error instanceof Error) ? undefined : error.stack,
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
