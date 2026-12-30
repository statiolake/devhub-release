/**
 * Files read, saved, listed and looked at for changes, each as one command
 * wherever `exec` runs it: every machine that is not this one, and this one
 * while its disk does not answer (`fileThreads.ts`).
 */

import { briefly } from "./briefly.js";
import { isSha256Hex } from "../../model/sha256.js";
import { machineScript, whyFailed } from "./machineScript.js";
import { Buffer } from "node:buffer";
import type { ExecRequest, ExecResult } from "./runtime.js";
import {
	FILE_LOOK_TIMEOUT_MS,
	type FileAsk,
	type FileFound,
	type FileSaved,
	transferTimeoutMs,
	versionOf,
} from "./wholeFile.js";
import { OperationDeadline } from "../terminal/command.js";
import {
	ABSENT,
	ANSWER_LINE_BYTES,
	LISTED,
	answerBytes,
	bytesComing,
	fileFound,
	fileSaved,
	READ_FILE,
	readArguments,
	SAVE_FILE,
	saveArguments,
	VERSIONS,
} from "./wholeFileScripts.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	PROBE_LIMITS,
	wholeAnswer,
	PROBE_TIMEOUT_MS,
	saidFileError,
} from "./remoteScript.js";
import { failureText } from "../../model/failure.js";
import { programWhy } from "../../model/programSaid.js";
import type { DirectoryEntry } from "../../model/directoryEntry.js";
import { succeeded } from "../../model/endedWords.js";

type RunCommand = (request: ExecRequest) => Promise<ExecResult>;

/** How long the bytes may take is known once their number has come. */
export async function readFileBy(
	exec: RunCommand,
	path: string,
	ask: FileAsk,
): Promise<FileFound> {
	const deadline = OperationDeadline.in(FILE_LOOK_TIMEOUT_MS);
	let begun: string | undefined = "";
	const result = await exec({
		argv: machineScript(READ_FILE, readArguments(path, ask)),
		deadline,
		cancel: new CancellationToken(),
		limits: wholeAnswer(answerBytes(ask.atMost)),
		onOutput: (chunk) => {
			if (begun === undefined) return;
			begun += chunk.toString("latin1", 0, ANSWER_LINE_BYTES);
			const bytes = bytesComing(begun);
			if (bytes === undefined) return;
			begun = undefined;
			deadline.allow(transferTimeoutMs(bytes));
		},
	});
	if (!succeeded(result)) throw saidFileError(path, result);
	return fileFound(result.stdout);
}

/**
 * The command is ended at `deadline`, which on this machine can stop it half
 * way through a write; on another it goes on without its connection.
 */
export async function saveFileBy(
	exec: RunCommand,
	path: string,
	bytes: Uint8Array,
	over: string | null,
	mode: number | undefined,
	deadline: OperationDeadline,
): Promise<FileSaved> {
	const version = versionOf(bytes);
	let result: ExecResult;
	try {
		result = await exec({
			argv: machineScript(
				SAVE_FILE,
				saveArguments(path, bytes.byteLength, over, version, mode),
			),
			stdin: bytes,
			deadline,
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
		});
	} catch (failure: unknown) {
		return { kind: "unanswered", reason: failureText(failure) };
	}
	const said = programWhy(result.stderr);
	switch (result.code) {
		case 0:
			return fileSaved(result.stdout, said, version);
		case 1:
			throw saidFileError(path, result);
		default:
			// The script ends in 0 or 1: this is the way to it (ssh's `SSH_FAILED`).
			return {
				kind: "unanswered",
				reason: whyFailed(result),
			};
	}
}

/**
 * The most paths, and bytes of them, one command is given: on its way to
 * another machine it is one word of a command line, which
 * `EXEC_ARGUMENT_LIMIT` bounds, and it is quoted more than once.
 */
const BATCH_PATHS = 200;
const BATCH_BYTES = 16 * 1024;

export function* batches<T>(
	items: readonly T[],
	path: (item: T) => string,
): Generator<readonly T[]> {
	let batch: T[] = [];
	let bytes = 0;
	for (const one of items) {
		const size = Buffer.byteLength(path(one));
		if (
			batch.length > 0 &&
			(batch.length === BATCH_PATHS || bytes + size > BATCH_BYTES)
		) {
			yield batch;
			batch = [];
			bytes = 0;
		}
		batch.push(one);
		bytes += size;
	}
	if (batch.length > 0) yield batch;
}

export interface Followed {
	readonly path: string;
	readonly as: "file" | "folder";
}

/**
 * In the order of `followed`: the hash of a file's bytes or of a folder's
 * listing, `null` where nothing is, and `undefined` where the machine did not
 * say, which a look at that one path tells more of. It rejects for nothing.
 */
export async function versionsBy(
	exec: RunCommand,
	followed: readonly Followed[],
	atMost: number,
): Promise<readonly (string | null | undefined)[]> {
	const versions: (string | null | undefined)[] = [];
	for (const batch of batches(followed, (one) => one.path)) {
		let lines: readonly string[] = [];
		try {
			const result = await exec({
				argv: machineScript(VERSIONS, [
					String(atMost),
					...batch.flatMap(({ as, path }) => [as, path]),
				]),
				...briefly(FILE_LOOK_TIMEOUT_MS),
			});
			lines = result.stdout.toString("latin1").split("\n");
		} catch {
			// Each path is then looked at by itself, and that look says why.
		}
		batch.forEach((_, at) => {
			const line = lines[at] ?? "";
			versions.push(
				line === "absent" ? null : isSha256Hex(line) ? line : undefined,
			);
		});
	}
	return versions;
}

const LIST_DIRECTORY = [
	ABSENT,
	LISTED,
	`if [ -d "$1" ]; then listed "$1"; exit; fi`,
	`if [ -e "$1" ]; then echo "ls: $1: Not a directory" >&2; exit 1; fi`,
	`absent "$1"`,
	`echo "ls: $1: No such file or directory" >&2; exit 1`,
].join("\n");

/** The most of a folder's names read: hundreds of thousands of them. */
const LISTING_BYTES = 16 * 1024 * 1024;

export async function listBy(
	run: RunCommand,
	path: string,
): Promise<readonly DirectoryEntry[]> {
	const result = await run({
		argv: machineScript(LIST_DIRECTORY, [path]),
		deadline: OperationDeadline.in(PROBE_TIMEOUT_MS),
		cancel: new CancellationToken(),
		limits: wholeAnswer(LISTING_BYTES),
	});
	if (!succeeded(result)) throw saidFileError(path, result);
	return result.stdout
		.toString("utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) =>
			line.endsWith("/")
				? { name: line.slice(0, -1), directory: true }
				: { name: line, directory: false },
		);
}
