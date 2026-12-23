/**
 * A Claude session's past, read back from its file.
 *
 * Codex's `thread/resume` answers with the thread's turns, which its adapter
 * already draws. Claude's stream-json with `--resume` prints nothing of the
 * past, so the session's file is read at launch and its conversation — the
 * chain of messages from its last one back to its first — is put at the head
 * of the journal as `devhub_history` lines, before the CLI prints anything.
 * The adapter reads them like every other line, live or replayed, so the
 * history is part of the conversation rather than a second source beside it.
 */

import { drawsAttachment } from "./decode.js";
import {
	claudeSessionFile,
	claudeSessionFolder,
	claudeWorkflowFile,
} from "./sessionFiles.js";
import type { SessionId } from "../../../../model/ids.js";
import {
	type ReadingMachine,
	readSettled,
	readText,
	unread,
} from "../../../runtime/wholeText.js";
import { jsonRecord, type SessionProfile } from "../sessionReading.js";
import type { Runtime } from "../../../runtime/runtime.js";
import { claudeSessionProject } from "./sessions.js";
import { SessionNotResumable } from "../failures.js";
import { machinePrefix } from "../../../../model/machineName.js";
import { workflowEnded } from "./taskEvents.js";
import { recordedMessage } from "./spoken.js";

/**
 * The records of Claude session `session`'s file, and the numbers (from 1) of
 * the lines that hold none.
 *
 * Claude's own resume reads past a line that is not a JSON object — one an
 * unclean end left as NUL bytes, or cut short — and so does DevHub, wherever
 * it is in the file (the CLI appends after it when the session goes on). It
 * is not passed over unsaid: each such line is logged by its number, never
 * by its content, and the history says how many were left out. The file
 * itself is never written.
 */
function claudeRecords(
	session: SessionId,
	text: string,
): {
	readonly records: readonly Record<string, unknown>[];
	readonly broken: readonly number[];
} {
	const records: Record<string, unknown>[] = [];
	const broken: number[] = [];
	text.split("\n").forEach((line, index) => {
		if (line.trim().length === 0) return;
		const record = jsonRecord(line);
		if (record === undefined) broken.push(index + 1);
		else records.push(record);
	});
	if (broken.length > 0) {
		console.warn(
			`[devhub] Claude's session ${session}: line ${broken.join(", ")} of its file is not a JSON object (an unclean end's NUL bytes, or a line cut short); read past, as the CLI's own resume does`,
		);
	}
	return { records, broken };
}

/** The largest session file DevHub reads back as history. */
const MAX_HISTORY_BYTES = 32 * 1024 * 1024;

/**
 * Claude session `session`'s conversation, as the journal lines its adapter
 * reads as history. Refused, with the reason, when the session is not there
 * or cannot be read whole.
 */
export async function claudeHistory(
	runtime: Runtime,
	profile: SessionProfile,
	root: string,
	session: SessionId,
): Promise<readonly string[]> {
	const directory = await claudeSessionProject(
		runtime,
		profile,
		await runtime.realpath(root),
		session,
	);
	const path = claudeSessionFile(directory, session);
	const found = await readSettled(runtime, path, { atMost: MAX_HISTORY_BYTES });
	if (found.kind === "absent")
		throw new SessionNotResumable(
			`${machinePrefix(runtime.names)}${root} に Claude のセッション ${session} がありません（${path} がない）。`,
		);
	// The CLI resumes it whatever its size: the conversation goes on, and
	// says that its past is not drawn.
	if (found.kind === "large")
		return [
			historyWarning(
				`このセッションのファイルは DevHub が読み戻せる大きさ (${MAX_HISTORY_BYTES / 1024 / 1024} MiB) を超えているため、これより前の会話はここに表示しません。CLI はすべて持っています。`,
			),
		];
	if (found.kind !== "bytes")
		throw unread(runtime, path, found, MAX_HISTORY_BYTES);
	const text = found.bytes.toString("utf8");
	return [
		...claudeHistoryLines(session, text),
		...(await workflowEnds(
			runtime,
			claudeSessionFolder(directory, session),
			text,
		)),
	];
}

/** The largest workflow record DevHub reads back. */
const MAX_WORKFLOW_BYTES = 4 * 1024 * 1024;

/**
 * How each workflow the session ran ended, as the `task_notification` the
 * live CLI printed for it: the session file keeps only the Workflow call's
 * launch (`toolUseResult` {status: "async_launched", taskType:
 * "local_workflow", runId, taskId}), and claude 2.1.328 keeps the run's
 * final phases and agents in `<session>/workflows/<runId>.json`. A run whose
 * record is gone or unreadable is left as its call drew it.
 */
export async function workflowEnds(
	runtime: ReadingMachine,
	sessionDirectory: string,
	text: string,
): Promise<readonly string[]> {
	const launches = workflowLaunches(text);
	const lines: string[] = [];
	for (const launch of launches) {
		let record: Record<string, unknown>;
		try {
			const read = await readText(
				runtime,
				claudeWorkflowFile(sessionDirectory, launch.runId),
				MAX_WORKFLOW_BYTES,
			);
			if (read === undefined) continue;
			const parsed: unknown = JSON.parse(read);
			if (typeof parsed !== "object" || parsed === null) continue;
			record = parsed as Record<string, unknown>;
		} catch {
			continue;
		}
		const line = workflowEnded(launch, record);
		if (line !== undefined) lines.push(line);
	}
	return lines;
}

/** The workflows a session file's Workflow calls launched. */
export function workflowLaunches(text: string): readonly {
	readonly runId: string;
	readonly taskId: string;
	readonly toolUseId: string;
}[] {
	const found = new Map<
		string,
		{ runId: string; taskId: string; toolUseId: string }
	>();
	for (const line of text.split("\n")) {
		if (!line.includes("local_workflow")) continue;
		// A line that is not a record is logged where the history is read.
		const record = jsonRecord(line);
		if (record === undefined) continue;
		const result = record["toolUseResult"] as
			| Record<string, unknown>
			| undefined;
		if (
			typeof result !== "object" ||
			result === null ||
			result["taskType"] !== "local_workflow" ||
			typeof result["runId"] !== "string" ||
			typeof result["taskId"] !== "string" ||
			!/^[\w.-]+$/u.test(result["runId"])
		)
			continue;
		const content = (
			record["message"] as Record<string, unknown> | undefined
		)?.["content"];
		const block = Array.isArray(content)
			? (content as Record<string, unknown>[]).find(
					(each) => each?.["type"] === "tool_result",
				)
			: undefined;
		const toolUseId = block?.["tool_use_id"];
		if (typeof toolUseId !== "string") continue;
		found.set(result["runId"], {
			runId: result["runId"],
			taskId: result["taskId"],
			toolUseId,
		});
	}
	return [...found.values()];
}

/**
 * The conversation a session file holds, as `devhub_history` lines.
 *
 * The file is a tree: every record names its parent, and a rewind leaves the
 * abandoned branch in the file. What Claude resumes is the chain from the
 * last message back to the first, so that is what is drawn — across a
 * compaction too, whose boundary names the message before it as its logical
 * parent. Of the chain, what a live conversation would have shown is kept:
 * the person's and the assistant's messages (not a subagent's, not a meta
 * message Claude adds, not the summary a compaction wrote), the system
 * events (the compaction itself, a command the CLI ran, an away summary —
 * the adapter decides which it draws, as it does live), a message the person
 * queued mid-turn, and a file the person attached or that changed outside
 * the conversation. The other attachments are the CLI's notes to the model
 * (reminders, listings, the environment), which nothing live shows either.
 */
export function claudeHistoryLines(
	session: SessionId,
	text: string,
): readonly string[] {
	const { records, broken } = claudeRecords(session, text);
	// Where each uuid is written. Claude writes some records again under the
	// same uuid (an attachment carried across a compaction), so a uuid can
	// name more than one line.
	const byUuid = new Map<string, number[]>();
	records.forEach((record, position) => {
		const uuid = record["uuid"];
		if (typeof uuid !== "string") return;
		const at = byUuid.get(uuid);
		if (at === undefined) byUuid.set(uuid, [position]);
		else at.push(position);
	});
	const chain: Record<string, unknown>[] = [];
	const visited = new Set<number>();
	// The conversation as it stood when line `position` was written: the
	// last record of the main chain above it (not a subagent's) that the walk
	// has not drawn yet. The whole file's conversation is the one standing
	// below its last line.
	const standingAbove = (position: number): number | undefined => {
		for (let at = position - 1; at >= 0; at -= 1) {
			const record = records[at]!;
			if (
				typeof record["uuid"] === "string" &&
				record["isSidechain"] !== true &&
				!visited.has(at)
			)
				return at;
		}
		return undefined;
	};
	// Each record goes on at its parent (`parentUuid`, else a compaction
	// boundary's `logicalParentUuid`). Of the lines a parent uuid names, the
	// chain takes the last one above the record, as Claude writes some
	// records twice under one uuid; a parent written only after its child is
	// still its parent (the CLI finds a record by its uuid), so the last line
	// with that uuid then. When the parent names no record the walk has not
	// yet drawn — none at all, or one of the conversation after the record,
	// as a boundary's logical parent can be a reminder Claude wrote only
	// after the summary, under it — the record goes on at the conversation
	// standing above it in the file. The walk never draws a line twice, and
	// every session the CLI resumes is drawn back to its first record.
	let next = standingAbove(records.length);
	while (next !== undefined) {
		const at = next;
		const record = records[at]!;
		visited.add(at);
		chain.push(record);
		const parent = record["parentUuid"] ?? record["logicalParentUuid"];
		const written = typeof parent === "string" ? byUuid.get(parent) : undefined;
		const named =
			written === undefined
				? undefined
				: ([...written].reverse().find((position) => position < at) ??
					written.at(-1)!);
		next =
			named === undefined || visited.has(named) ? standingAbove(at) : named;
	}
	const history = (fields: Record<string, unknown>) =>
		JSON.stringify({ type: "devhub_history", record: fields });
	return [
		...(broken.length > 0
			? [
					historyWarning(
						`このセッションのファイルのうち ${broken.length} 行は壊れていて読めないため (異常終了で NUL バイトになった行や途中で切れた行)、読み飛ばしました。それ以外の会話はそのまま続けられます。`,
					),
				]
			: []),
		...chain.reverse().flatMap((record) => {
			if (record["isSidechain"] === true) return [];
			if (record["type"] === "system") return [history(systemEvent(record))];
			const attachment = record["attachment"] as
				| Record<string, unknown>
				| undefined;
			if (
				record["type"] === "attachment" &&
				drawsAttachment(attachment?.["type"])
			)
				return [history({ type: "attachment", attachment })];
			const message = recordedMessage(record);
			if (message === undefined) return [];
			const { uuid } = record;
			// The CLI's own way of saying that a task ended, and a message taken
			// in while a turn ran, as the user messages they are to the model.
			if (message.who === "task" || record["type"] === "attachment")
				return [
					history({
						type: "user",
						uuid,
						message: {
							role: "user",
							content: message.who === "task" ? message.text : message.content,
						},
					}),
				];
			return [
				history({
					type: record["type"],
					uuid,
					message: record["message"],
					// Whether a call only started its task in the background, in the
					// field stream-json prints it in.
					...(record["toolUseResult"] === undefined
						? {}
						: { tool_use_result: record["toolUseResult"] }),
				}),
			];
		}),
	];
}

/**
 * DevHub's own word at the head of a history it could not read whole, as a
 * warning the adapter draws (an `informational` system event).
 */
function historyWarning(content: string): string {
	return JSON.stringify({
		type: "devhub_history",
		record: {
			type: "system",
			subtype: "informational",
			level: "warning",
			content,
		},
	});
}

/**
 * The system events a session file keeps in the CLI's own field names
 * (`originalModel`), which stream-json prints snake_case (`original_model`).
 */
const SNAKE_CASED = new Set([
	"model_refusal_fallback",
	"model_fallback",
	"model_consent_fallback",
	"model_refusal_no_fallback",
]);

function snakeCased(record: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [
			key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`),
			value,
		]),
	);
}

/**
 * A session file's system record, in the shape stream-json prints the same
 * event: the compaction's metadata under the name and keys the wire uses.
 */
function systemEvent(record: Record<string, unknown>): Record<string, unknown> {
	if (
		typeof record["subtype"] === "string" &&
		SNAKE_CASED.has(record["subtype"])
	)
		return snakeCased(record);
	const { compactMetadata, ...rest } = record;
	if (compactMetadata === undefined || compactMetadata === null) return rest;
	const metadata = compactMetadata as Record<string, unknown>;
	return {
		...rest,
		compact_metadata: {
			trigger: metadata["trigger"],
			pre_tokens: metadata["preTokens"],
		},
	};
}
