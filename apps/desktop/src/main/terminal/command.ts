/**
 * Running one bounded command: an operation deadline that started at the
 * caller's first probe, a byte cap per stream, and cancellation. A provider
 * that hangs, floods or forks must not be able to hold an operation open.
 */

import { errnoFromMessage } from "../../model/errnoSaid.js";
import { socketPathMost } from "../runtime/socketDirectory.js";
import { bufferOf } from "../../model/bytes.js";
import { programSaid } from "../../model/programSaid.js";
import { failureText } from "../../model/failure.js";
import type { ExecLimits, ExecResult } from "../runtime/runtime.js";
import {
	CancellationToken,
	portFailure,
	type PortFailure,
	spawnFailure,
} from "./ports.js";
import {
	RUN_HERE,
	type ChildError,
	type ChildRunner,
	type CommandSpec,
	type OutputStream,
} from "./childRun.js";
import { cutTo, saidLines } from "../../model/cutText.js";
import { utf8Of } from "../../model/utf8.js";

export const NOT_ASKED_FOR = "a record from a listing DevHub did not ask for";

/**
 * `process.env` and everything derived from it can hold `undefined`, and a PTY
 * is handed a map of strings. Dropping rather than stringifying: a variable
 * whose value is the word "undefined" is a variable a shell will act on.
 */
export function definedEnvironment(
	environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const defined: Record<string, string> = {};
	for (const [name, value] of Object.entries(environment)) {
		if (value !== undefined) defined[name] = value;
	}
	return defined;
}

export const MAX_OUTPUT_BYTES = 128 * 1024;
export const MAX_LINES = 2048;
export const MAX_LINE_BYTES = 4096;
export const MAX_ROOT_METADATA_BYTES = 16 * 1024;

/**
 * How long an operation may go without an answer.
 *
 * It is a watchdog on *silence*, not a budget for the whole operation: an
 * attach runs a sequence of commands, and on a cold start several attaches and
 * the Agent reconciler all do it at once. Every one of those commands answered
 * in milliseconds and the operation still ran past a fixed three-second budget,
 * which reported "the terminal runtime did not answer in time" about a tmux
 * that had answered every single time.
 *
 * So the clock is reset by an answer, and only by an answer. A sequence that
 * stalls halfway through trips it where it stalled.
 */
export class OperationDeadline {
	private expiresAt: number;

	private constructor(private readonly budget: number) {
		this.expiresAt = Date.now() + budget;
	}

	static in(milliseconds: number): OperationDeadline {
		return new OperationDeadline(milliseconds);
	}

	/**
	 * For a timeout diagnostic to name: a sentence that leaves it out asks the
	 * reader to guess whether the runtime is wedged or merely slow.
	 */
	get budgetMs(): number {
		return this.budget;
	}

	get remaining(): number {
		return this.expiresAt - Date.now();
	}

	/** A command that failed has answered too. */
	answered(): void {
		this.expiresAt = Date.now() + this.budget;
	}

	/**
	 * From here, the command already running included: how much is to come is said
	 * by the command itself, once it has begun.
	 */
	allow(milliseconds: number): void {
		this.expiresAt = Date.now() + milliseconds;
	}

	/**
	 * Asked again when the time comes, because the deadline may have moved
	 * meanwhile (`answered`, `allow`). Returns the way to stop.
	 */
	onPassed(listener: () => void): () => void {
		const ring = () => {
			if (this.remaining <= 0) listener();
			else timer = setTimeout(ring, this.remaining);
		};
		let timer = setTimeout(ring, Math.max(0, this.remaining));
		return () => {
			clearTimeout(timer);
		};
	}

	/** Cancellation wins over expiry: an abandoned operation is not a timeout. */
	check(cancel: CancellationToken): void {
		cancel.check();
		if (this.remaining <= 0) throw portFailure("timed_out");
	}
}

let childRunner: ChildRunner = RUN_HERE;

/** Every bounded command from now on. */
export function setChildRunner(runner: ChildRunner | undefined): void {
	childRunner = runner ?? RUN_HERE;
}

/**
 * The child is its own process group, so a provider that forks (tmux does) can
 * be terminated as a whole rather than leaving a descendant holding a pipe. The
 * deadline covers the drain of its streams, not only its exit. When several
 * failures apply, the first of them is the operation's.
 */
export function runBounded(
	spec: CommandSpec,
	deadline: OperationDeadline,
	cancel: CancellationToken,
	limits: ExecLimits,
	stdin?: Uint8Array,
	onOutput?: (chunk: Buffer, stream: OutputStream) => void,
): Promise<ExecResult> {
	deadline.check(cancel);
	return new Promise<ExecResult>((resolve, reject) => {
		let settled = false;
		const run = childRunner.run(
			{
				file: spec.file,
				args: spec.args,
				cwd: spec.cwd,
				env: spec.env,
				stdin,
				stdoutBytes: limits.stdoutBytes,
				stderrBytes: limits.stderrBytes,
				overflow: limits.overflow.kind,
				streamOutput: onOutput !== undefined,
				...(spec.hub === undefined ? {} : { hub: spec.hub }),
				...(spec.ownSsh === undefined ? {} : { ownSsh: spec.ownSsh }),
			},
			onOutput === undefined
				? undefined
				: (chunk, stream) => {
						// What a killed child still had in its pipe is not news to a caller that
						// has its answer.
						if (settled) return;
						onOutput(bufferOf(chunk), stream);
					},
		);
		const finish = (failure?: unknown, output?: ExecResult) => {
			if (settled) return;
			settled = true;
			unwatch();
			unhook();
			if (failure) {
				run.kill();
				reject(failure);
			} else {
				resolve(output as ExecResult);
			}
		};
		run.outcome.then(
			(outcome) => {
				switch (outcome.kind) {
					case "closed":
						deadline.answered();
						finish(undefined, {
							code: outcome.code,
							signal: outcome.signal,
							stdout: bufferOf(outcome.stdout),
							stderr: bufferOf(outcome.stderr),
						});
						return;
					case "spawn-error":
						// A process host that threw, a hub that went away.
						finish(
							spawnFailure(
								spec.file,
								outcome.error,
								errnoError(outcome.error),
								spec.cwd,
							),
						);
						return;
					case "stdin-error":
						finish(
							portFailure("failed", {
								technical: `${spec.file} stopped reading its input before all of it was written (${outcome.error.code ?? failureText(outcome.error)})`,
								cause: errnoError(outcome.error),
							}),
						);
						return;
					case "overflow":
						finish(
							limits.overflow.kind === "fail"
								? limits.overflow.failure()
								: new Error("a truncating command reported an overflow"),
						);
						return;
				}
			},
			(failure: unknown) => finish(failure),
		);

		const unwatch = deadline.onPassed(() => {
			finish(portFailure("timed_out"));
		});
		const unhook = cancel.onCancelled(() => {
			finish(portFailure("cancelled"));
		});
	});
}

/** As near as data can say it. */
function errnoError(error: ChildError): NodeJS.ErrnoException {
	const rebuilt: NodeJS.ErrnoException = new Error(error.message);
	if (error.code !== undefined) rebuilt.code = error.code;
	return rebuilt;
}

/**
 * An answer DevHub could not read, and which rule it broke. It is described
 * here because tmux said nothing about it. Such an answer is refused whole,
 * never a partial one to be used anyway.
 */
export function shapeFailure(broke: string): PortFailure {
	return portFailure("failed", {
		technical: `DevHub could not read what tmux answered: it had ${broke}.`,
	});
}

function textOf(output: Buffer): string {
	const text = decodeUtf8(output);
	if (text.includes("\0")) throw shapeFailure("a NUL byte");
	return text;
}

export function parseLines(output: Buffer): string[] {
	const text = textOf(output);
	const lines: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		if (line.length === 0) continue;
		if (line.length > MAX_LINE_BYTES || lines.length === MAX_LINES) {
			throw shapeFailure("more lines, or a longer one, than it can hold");
		}
		lines.push(line);
	}
	return lines;
}

/**
 * What a tmux `-F` format of DevHub's delimits its answer with.
 *
 * Neither can arrive from the values themselves: they are C0 control
 * characters, and every field DevHub reads this way is a tmux-generated name, a
 * marker DevHub wrote, or a program's or folder's name with both taken out
 * (`PTY_FACTS`). If one ever did appear inside a value, the
 * record would fail to parse or fail to match, and is not acted on.
 */
export const FIELD_SEPARATOR = "\u001f";
export const RECORD_SEPARATOR = "\u001e";

function notTooMuch(output: Buffer): void {
	if (output.byteLength > MAX_OUTPUT_BYTES)
		throw shapeFailure("too much of it");
}

const UNTERMINATED = "an unterminated record";
export const WRONG_WIDTH = "a record of the wrong width";

/**
 * The newline tmux appends after each expanded format is *not* the record
 * separator: a marker value may contain newlines (a path legitimately can), and
 * splitting on them would tear one session's identity into two half-read ones.
 *
 * A record is *text*, not fields: one client queue can mix a fixed-width
 * listing with a `capture-pane` whose answer is a screen.
 */
export function splitRecords(output: Buffer): string[] {
	notTooMuch(output);
	const text = textOf(output);
	if (text.length === 0) return [];
	const chunks = text.split(RECORD_SEPARATOR);
	// Every record is terminated: what follows the last one is the newline tmux
	// appended to it.
	if (chunks.pop() !== "\n") throw shapeFailure(UNTERMINATED);
	if (chunks.length > MAX_LINES)
		throw shapeFailure("more records than it can hold");
	return chunks.map((chunk, index) => {
		if (index === 0) return chunk;
		if (!chunk.startsWith("\n")) throw shapeFailure(UNTERMINATED);
		return chunk.slice(1);
	});
}

/**
 * DevHub wrote the format, so tmux answering in a different shape means the two
 * disagree about what was asked.
 */
export function fieldsOf(record: string, count: number): string[] {
	const fields = record.split(FIELD_SEPARATOR);
	if (fields.length !== count) throw shapeFailure(WRONG_WIDTH);
	return fields;
}

export function parseRecords(output: Buffer, fieldCount: number): string[][] {
	return splitRecords(output).map((record) => {
		const fields = fieldsOf(record, fieldCount);
		for (const field of fields) {
			if (field.length > MAX_ROOT_METADATA_BYTES) {
				throw shapeFailure("a field longer than it can hold");
			}
		}
		return fields;
	});
}

/**
 * The one place provider output is read as *content* rather than as identity.
 * It must be valid UTF-8, since a pane mid-way through a multi-byte sequence
 * would otherwise reach the detector as replacement characters and quietly stop
 * matching; but it is not required to end in a newline, and its embedded
 * newlines are the lines the rules read.
 */
export function parseCapture(output: Buffer): string {
	notTooMuch(output);
	return decodeUtf8(output);
}

function decodeUtf8(output: Buffer): string {
	const text = utf8Of(output);
	if (text === undefined) throw shapeFailure("bytes that are not UTF-8");
	return text;
}

/**
 * What a failed tmux client said about the server it tried to reach.
 * - `no_server`: nothing is listening, which is an answer and not a failure.
 * - `server_lost`: the client reached a server, and it went away under it.
 * - `socket_unusable`: the client never got as far as a server.
 * - `reached`: anything else. The server refused, which the caller reads for
 *   itself: a marker probe as a foreign server, any other command as its own
 *   refusal.
 */
export type ServerReach =
	| { readonly kind: "no_server" }
	| { readonly kind: "server_lost" }
	| { readonly kind: "socket_unusable"; readonly failure: PortFailure }
	| { readonly kind: "reached" };

/** tmux's own line for a path it could not connect to, create or make. */
const SOCKET_ERROR =
	/^(?:error connecting to|error creating|couldn't create directory) (.+) \((.+)\)$/u;
const UNSAFE_DIRECTORY = /^directory .+ has unsafe permissions$/u;
/** Of a line of tmux's in a detail. */
const MAX_SOCKET_LINE = 512;

/**
 * The one stderr classification the runtime makes.
 *
 * Everything it reads as `reached` is, to a marker probe, a *foreign* server,
 * which is the fail-closed answer: DevHub refuses a socket it cannot prove is
 * its own. So a way of saying "there is no server" that is missing here
 * declares DevHub's own socket somebody else's, and so does a way of saying
 * "the socket cannot be used": a `TMUX_TMPDIR` too deep for a socket address
 * would reach the person as a conflict with another DevHub that does not exist.
 *
 * There is no server when tmux says:
 * - "no server running on <socket>": the socket is absent, or stale after a
 *   server was killed.
 * - "error connecting to <socket> (No such file or directory)": no socket.
 *
 * The server was lost when tmux says "server exited unexpectedly": the client
 * *did* connect. Read as a foreign one, it made DevHub declare its own socket
 * foreign for as long as the race lasted. It has two causes that are not the
 * same event: a command overlapping the end DevHub itself gave the server
 * (killing its last session ends it), and a server that died, which DevHub says
 * (`TmuxServer.serverDied`).
 *
 * Calling any of them "absent" costs no safety: the caller bootstraps a server
 * and verifies the marker on it before using it.
 *
 * The socket cannot be used when tmux says (its `client.c`, `server.c` and
 * `tmux.c`, as tmux 3.x prints them):
 * - "error connecting to <socket> (File name too long)", or "error creating
 *   <socket> (…)" from a server that could not bind it: the path does not fit
 *   in `sun_path`. Named, because it is the one with a fix to give: a shorter
 *   `TMUX_TMPDIR`.
 * - "error connecting to <socket> (<any other reason>)": permission denied, not
 *   a socket, …
 * - "couldn't create directory <dir> (…)", "error creating <dir> (…)",
 *   "directory <dir> has unsafe permissions", "no suitable socket path": the
 *   `tmux-<uid>` directory itself cannot be used.
 *
 * The last line is the one read, because tmux prints the reason it stopped
 * last; a line before it is a warning out of a sourced config.
 */
export function serverReach(stderr: Buffer): ServerReach {
	const said = saidLines(stderr.toString("utf8")).at(-1);
	if (said === undefined) return { kind: "reached" };
	const lower = said.toLowerCase();
	if (lower.startsWith("no server running") || lower === "no server") {
		return { kind: "no_server" };
	}
	if (lower.includes("server exited unexpectedly")) {
		return { kind: "server_lost" };
	}
	const socket = SOCKET_ERROR.exec(said);
	if (socket !== null) {
		const [, path = "", reason = ""] = socket;
		const errno = errnoFromMessage(reason);
		if (errno === "ENOENT" && said.startsWith("error connecting")) {
			return { kind: "no_server" };
		}
		if (errno === "ENAMETOOLONG") {
			return {
				kind: "socket_unusable",
				failure: portFailure("socket_path_too_long", {
					reason: {
						message: `${path} is ${String(Buffer.byteLength(path, "utf8"))} bytes; macOS allows ${String(socketPathMost("darwin"))} and Linux ${String(socketPathMost("linux"))}. Set TMUX_TMPDIR to a shorter directory.`,
						shown: `tmux のソケットのパス ${path} は ${String(Buffer.byteLength(path, "utf8"))} バイトで、長すぎます（macOS は ${String(socketPathMost("darwin"))}、Linux は ${String(socketPathMost("linux"))} バイトまで）。環境変数 TMUX_TMPDIR に短いパスのフォルダを指定してから、DevHub を起動し直してください。`,
					},
				}),
			};
		}
		return unusableSocket(programSaid(said));
	}
	if (UNSAFE_DIRECTORY.test(said) || said === "no suitable socket path") {
		return unusableSocket(programSaid(said));
	}
	return { kind: "reached" };
}

/**
 * tmux's line is quoted rather than paraphrased because it already names the
 * path and the operating system's reason, which is everything to go and look
 * at.
 */
function unusableSocket(why: string): ServerReach {
	const said = cutTo(why, MAX_SOCKET_LINE);
	return {
		kind: "socket_unusable",
		failure: portFailure("socket_unusable", {
			reason: {
				message: `tmux could not use its socket: ${said}`,
				shown: `tmux がソケットを使えませんでした（tmux: ${said}）。`,
			},
		}),
	};
}
