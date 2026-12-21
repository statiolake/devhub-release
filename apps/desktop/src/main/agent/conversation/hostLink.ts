/**
 * DevHub's side of one GUI Agent's host: its journal, its input, its ending.
 *
 * Bytes and lines only. What a line *means* is the protocol adapter's
 * business, a layer up; this knows the state directory contract
 * (`hostScript.ts`) and the `Runtime` of the machine it is on, and nothing
 * about Claude or Codex.
 *
 * It holds nothing that a DevHub restart could lose. The host keeps running in
 * its tmux session whatever happens here, and a new `HostLink` on the same
 * directory — in the same DevHub or the next one — is attached by asking for
 * the journal from an offset. So "re-attach" is not an operation; it is
 * `lines(offset)` again.
 *
 * Every way this can fail is a `HostLinkFailure` with a code, and nothing is
 * caught and left there: a stream that stopped, a journal that shrank, a host
 * that is not there to write to, all reach the caller, which is the one place
 * that decides what a person sees. A command DevHub runs on the machine that
 * the machine failed — it did not answer in time, could not be reached —
 * is one too, read or write alike (`linkFailure`): the host is out of reach
 * for now, not over, and following it again is what recovers.
 */

import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { OperationDeadline } from "../../terminal/command.js";
import { CancellationToken } from "../../terminal/ports.js";
import {
	machineNote,
	machinePrefix,
	type ExecLimits,
	type ExecRequest,
	type ExecResult,
	type Runtime,
} from "../../runtime/runtime.js";
import {
	argvWords,
	ENDING_SCRIPT,
	REPLACE_SCRIPT,
	REPLACED,
	RESTART_SCRIPT,
	SENT_LOG_SCRIPT,
	STREAM_EXIT,
	STREAM_NAME,
	STREAM_POLL_TENTHS,
	STREAM_SCRIPT,
	UNREPLACE_SCRIPT,
	WRITE_EXIT,
	WRITE_SCRIPT,
} from "./hostScript.js";
import { failureText, NamedFailure } from "../../../model/wire.js";
import { REAP_EXIT } from "../../terminal/processTree.js";

/**
 * What a DevHub attaching again knows of how long the Agent has sat, by this
 * machine's clock: on the first line, the seconds since `out` or `in.log`
 * last changed; on a second, when DevHub left one, the `idle` record's
 * journal offset and the seconds since the time it names. Nothing when there
 * is no journal. GNU and busybox `stat -c`, BSD's `-f`.
 */
const LAST_ACTIVITY_SCRIPT = `[ -f "$1/out" ] || exit 0
m() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"; }
n=$(date +%s) || exit 1
a=$(m "$1/out") || exit 1
if [ -f "$1/in.log" ]; then b=$(m "$1/in.log") || exit 1; [ "$b" -le "$a" ] || a=$b; fi
echo $(( n - a ))
[ -f "$1/idle" ] || exit 0
read -r o t <"$1/idle" || exit 1
echo "$o $(( n - t ))"
`;

/**
 * DevHub's record that the conversation became idle at journal offset `$2`,
 * `$3` seconds ago, by this machine's clock: `idle`, replaced whole.
 */
const MARK_IDLE_SCRIPT = `t=$(( $(date +%s) - $3 )) || exit 1
printf '%s %s\\n' "$2" "$t" >"$1/idle.new" || exit 1
exec mv -f "$1/idle.new" "$1/idle"
`;

/**
 * How long a GUI Agent has sat, as its host's files say (`HostLink.lastActivity`).
 */
export interface LastActivity {
	/** Seconds since the journal or the input log last changed. */
	readonly journalAge: number;
	/**
	 * DevHub's own record of when the conversation last became idle
	 * (`HostLink.markIdle`): at which journal offset, and how many seconds
	 * ago. Absent when no DevHub left one.
	 */
	readonly idle: { readonly offset: number; readonly age: number } | undefined;
}

/** Why the link to a host could not do what it was asked. */
export type HostLinkFailureCode =
	/** The host never wrote its `pid`, or ended before it did. */
	| "host_not_started"
	/** A write found no host running to take it. */
	| "host_gone"
	/** `ending()` was asked of a host that is still running. */
	| "host_running"
	/** The state directory, or a file the contract says is in it, is not there. */
	| "state_missing"
	/** The journal is shorter than what was already read from it. */
	| "journal_truncated"
	/** The stream following the journal stopped for another reason. */
	| "stream_lost"
	/** A write did not complete: refused, or not taken before its deadline. */
	| "write_failed"
	/**
	 * A read DevHub needed of the host or its machine (opening the host, its
	 * small files, the end of its journal) did not complete: the machine did
	 * not answer in time, could not be reached, or could not run it.
	 */
	| "read_failed"
	/**
	 * A read or write the machine refused because DevHub stopped connecting
	 * to it until the person signs in again (`machine_sign_in_failed`): the
	 * host is out of reach as for `read_failed`, for as long as the sign-in
	 * stands, which no number of attempts makes shorter.
	 */
	| "sign_in_failed"
	/** The host's files say something the contract does not allow. */
	| "unreadable"
	/**
	 * A restart stopped the CLI and set the next one going, but not every
	 * process the old CLI started could be stopped (`processTree.ts`).
	 */
	| "left_running"
	/**
	 * The host cannot start its CLI again itself: an earlier DevHub's, whose
	 * records do not say which process its CLI is, or which does not take a
	 * restart's argv (`RESTART_SCRIPT`, `WRITE_EXIT.notInPlace`). Nothing was
	 * signalled; a host started in its place is the remedy (`hostOn`).
	 */
	| "not_in_place"
	/**
	 * No host could be started in the place of one that cannot start its CLI
	 * again (`AgentWiring`, `replaceHost`). Whoever started none has said so
	 * to the person, with the program's own words as the notice's detail to
	 * copy; this failure's message is that sentence, in the person's words,
	 * so a caller that shows a failure's message shows nothing else, and one
	 * that raises a notice of its own for a failure raises none for this.
	 */
	| "not_replaced";

/** The CLI a host is started again as: the whole of its argv. */
export interface RestartedCli {
	readonly file: string;
	readonly args: readonly string[];
	/**
	 * The CLI's own variables, as its launch composed them. A host that
	 * starts its CLI again keeps the environment it was started with, so this
	 * is read only by a host started in the place of one that cannot
	 * (`hostOn`).
	 */
	readonly env?: Readonly<Record<string, string>>;
	/**
	 * The host's own environment is not this CLI's (`hostStart.ts`): its
	 * Agent was switched to another profile or account since the host
	 * started (`restart_agent` with a profile), whose variables and secrets
	 * (a `CLAUDE_CONFIG_DIR`, a key) the host does not have, or the host was
	 * started by an earlier DevHub, in that DevHub's environment (its PATH).
	 * Such a start is never made in place, where the old environment would
	 * stay: a host is started in its place under this one's (`hostOn`,
	 * `ReplaceHost`).
	 */
	readonly freshHost?: true;
}

export class HostLinkFailure extends Error {
	constructor(
		readonly code: HostLinkFailureCode,
		message: string,
		/**
		 * For a failure of `lines`: the offset to attach from again, which is
		 * everything that was delivered whole before it.
		 */
		readonly offset: number | undefined,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "HostLinkFailure";
	}
}

/** One line of the journal, without its newline. */
export interface JournalLine {
	readonly line: string;
	/**
	 * The byte offset just past this line's newline: the offset to pass to
	 * `lines` to continue after it, and the one to keep across a restart.
	 */
	readonly offset: number;
}

/** A line DevHub wrote to the host, and the journal offset it was written after. */
export interface SentRecord {
	readonly afterOffset: number;
	readonly line: string;
}

/** How a host that is no longer running ended. */
export type HostEnding =
	/** The CLI exited, and this is its status (128 + n for a signal). */
	| {
			readonly kind: "exited";
			readonly code: number;
			readonly stderrTail: string;
	  }
	/** The host could not start the CLI; the reason is in `stderrTail`. */
	| { readonly kind: "host_failed"; readonly stderrTail: string }
	/**
	 * Nothing was written down: tmux killed the session (DevHub's Stop, or a
	 * person's), or the machine went away under it.
	 */
	| { readonly kind: "vanished"; readonly stderrTail: string };

/** How long a write may take before the host is reported as not taking it. */
export const HOST_WRITE_TIMEOUT_MS = 10_000;
/** How long a read of the host's small files may take. */
const HOST_READ_TIMEOUT_MS = 20_000;
/**
 * The most of a journal (or of `in.log`) one read will take.
 *
 * A bound that fails rather than truncates: half a journal is not a shorter
 * conversation but a wrong one.
 */
const HOST_FILE_BYTES = 256 * 1024 * 1024;

function limits(what: string, path: string): ExecLimits {
	return {
		stdoutBytes: HOST_FILE_BYTES,
		stderrBytes: 8 * 1024,
		overflow: {
			kind: "fail",
			failure: () =>
				new HostLinkFailure(
					"unreadable",
					`${what} (${path}) が、DevHub が一度に読める ${String(HOST_FILE_BYTES)} バイトを超えています`,
					undefined,
				),
		},
	};
}

function lastLine(buffer: Buffer): string {
	const lines = buffer
		.toString("utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	return lines[lines.length - 1] ?? "";
}

/**
 * What a journal stream said about why it stopped: its own last sentence
 * (`say` in `STREAM_SCRIPT`), else the last line of its stderr. The stream
 * shares its stderr with the `tail -f` it runs, and GNU `tail` says "file
 * truncated" of its own accord when the journal shrinks, in its own time:
 * before the watchdog's sentence or, on a loaded machine, after it, as the
 * watchdog stops it, and even around it: `tail` writes its `tail: ` and
 * the rest of its line apart, and the stream's one write can land
 * between the two. So the sentence is looked for anywhere in a line.
 */
function streamSaid(buffer: Buffer): string {
	const own = `${STREAM_NAME}: `;
	const said = buffer
		.toString("utf8")
		.split("\n")
		.flatMap((line) => {
			const at = line.lastIndexOf(own);
			return at < 0 ? [] : [line.slice(at).trim()];
		});
	return said[said.length - 1] ?? lastLine(buffer);
}

/**
 * What a conversation says on its Agent's pane when the host's files are not
 * where DevHub made them, while its session is still there.
 *
 * DevHub removes them only once the Agent's session is gone, so this is never
 * DevHub's own doing: the host removed them (a clean of the home), or the path
 * DevHub works out moved under the Agent (its profile tag, or the home the
 * machine reports). They do not come back, so the conversation can neither
 * be read nor written again, and it says so once, with what is left to do.
 * Japanese, as the person reads it; the host's own sentence goes to the log.
 */
function stateMissing(directory: string, where: string, said: string): string {
	if (said.length > 0) {
		console.warn(
			`[devhub] the host files of a GUI Agent are gone: ${said}${where}`,
		);
	}
	return `このエージェントのホストの状態 ${machinePrefix(where)}${directory} が見つかりません。DevHub が消したのではなく、エージェントの実行中にホスト側で削除されたか (ホームの掃除など)、DevHub のプロファイルかホームの場所が変わったためです。この会話はもう読むことも送ることもできません。「ターミナルで続ける」でセッションを続けるか、エージェントを停止して、そのセッションを新しいエージェントで再開してください。`;
}

function describe(failure: unknown): string {
	return failureText(failure);
}

/**
 * Whether a failure is the machine's: it did not answer in time, could not be
 * reached, could not run what DevHub asked (a `PortFailure`, drawn as the
 * machine's; across the conversation engine's wire it is the same
 * `NamedFailure`, so it is told by its code), or DevHub stopped connecting to
 * it until it is signed in again. **The one rule** of what a machine failed,
 * which `linkFailure` takes a command's failure by, `lines` a stream's, and
 * `followsAgain` offers Retry by: `"sign_in"` for the last, `"machine"` for
 * the others, `undefined` for anything else.
 *
 * A machine's failure rejects one command before anything was read from it,
 * so whatever read the lines before it stands where the last whole line left
 * it, and doing the command again reads nothing twice.
 */
export function machineFailure(
	failure: unknown,
): "machine" | "sign_in" | undefined {
	if (!(failure instanceof NamedFailure)) return undefined;
	switch (failure.wire.code) {
		case "machine_timed_out":
		case "machine_unavailable":
		case "machine_command_failed":
			return "machine";
		case "machine_sign_in_failed":
			return "sign_in";
		default:
			return undefined;
	}
}

/** Whether a failure is the machine's (`machineFailure`). */
export function machineFailed(failure: unknown): failure is NamedFailure {
	return machineFailure(failure) !== undefined;
}

/**
 * A command DevHub ran for a host that failed, as the link's failure when the
 * machine failed it (`machineFailure`): `code`, or `sign_in_failed` for a
 * sign-in that stands, with `said` and the machine's own words. It is the
 * same for a read as for a write: the host is out of reach for now, not over,
 * and following it again recovers (`AgentConversation.reattach`). Anything
 * else is handed on as it is: a `HostLinkFailure` already (a read too large
 * to take), or DevHub's own failure, which no attempt gets past.
 */
export function linkFailure(
	failure: unknown,
	code: "read_failed" | "write_failed",
	said: string,
): unknown {
	if (failure instanceof HostLinkFailure) return failure;
	const machine = machineFailure(failure);
	if (machine === undefined) return failure;
	return new HostLinkFailure(
		machine === "sign_in" ? "sign_in_failed" : code,
		`${said}: ${describe(failure)}`,
		undefined,
		{ cause: failure },
	);
}

/**
 * What opening a host that failed is (`openedLater`): asking the machine
 * where its home is, the read every other one needs first.
 */
export function openingFailure(failure: unknown): unknown {
	return linkFailure(
		failure,
		"read_failed",
		"DevHub はこのエージェントのホストを開けませんでした",
	);
}

/**
 * What a link needs of its machine: to run a command, to follow a stream, and
 * the words that say where it is. A `Runtime`; in the conversation engine,
 * for an Agent on another machine, main's runtime of it at one remove
 * (`agentEngine/brokeredRuntime.ts`).
 */
export type HostRuntime = Pick<Runtime, "where" | "exec" | "spawnStream">;

export class HostLink {
	readonly #runtime: HostRuntime;
	readonly #directory: string;
	readonly #writeTimeoutMs: number;
	readonly #pollTenths: number;
	/** The last write, so that the next one starts after it. */
	#writes: Promise<unknown> = Promise.resolve();

	constructor(
		runtime: HostRuntime,
		stateDirectory: string,
		options: {
			readonly writeTimeoutMs?: number;
			/** `STREAM_SCRIPT`'s `$3`: how often the stream looks for the host's start and end. */
			readonly pollTenths?: number;
		} = {},
	) {
		this.#runtime = runtime;
		this.#directory = stateDirectory;
		this.#writeTimeoutMs = options.writeTimeoutMs ?? HOST_WRITE_TIMEOUT_MS;
		this.#pollTenths = options.pollTenths ?? STREAM_POLL_TENTHS;
		if (!Number.isSafeInteger(this.#pollTenths) || this.#pollTenths < 1) {
			throw new Error(
				`${String(this.#pollTenths)} is not a poll interval in tenths`,
			);
		}
	}

	get stateDirectory(): string {
		return this.#directory;
	}

	/**
	 * The journal, line by line, from `fromOffset` (a line boundary: 0, or an
	 * `offset` a previous line carried).
	 *
	 * It follows the journal as it grows, waiting for a host that has not
	 * started yet, and it ends in exactly two ways without a failure: `cancel`
	 * was cancelled, or the host is over and every byte of the journal has been
	 * delivered — including a last line with no newline, which a CLI killed in
	 * the middle of a write leaves behind and which is handed on as it is,
	 * because what it says is the next layer's to judge. Any other ending
	 * throws a `HostLinkFailure` carrying the offset to attach from again.
	 *
	 * `following` is called once the stream is following the journal: from
	 * an offset past 0, when `tail` has given the newline before it
	 * (`STREAM_SCRIPT`), which is not a line and is not delivered; from 0,
	 * which has no byte before it, never — its first line says so.
	 */
	async *lines(
		fromOffset: number,
		cancel: CancellationToken,
		following?: () => void,
	): AsyncGenerator<JournalLine> {
		if (!Number.isSafeInteger(fromOffset) || fromOffset < 0) {
			throw new Error(`${String(fromOffset)} is not a journal offset`);
		}
		const stream = this.#runtime.spawnStream({
			argv: [
				"/bin/sh",
				"-c",
				STREAM_SCRIPT,
				STREAM_NAME,
				this.#directory,
				String(fromOffset),
				String(this.#pollTenths),
			],
			cancel,
		});
		/** Everything before this was delivered as whole lines. */
		let delivered = fromOffset;
		let pending: Buffer = Buffer.alloc(0);
		/** The newline before `fromOffset` is still to come (`STREAM_SCRIPT`). */
		let lead = fromOffset > 0;
		/** What came in its place was not one: no line ends where DevHub read to. */
		let misplaced = false;
		try {
			for await (const chunk of stream.stdout) {
				let bytes = chunk;
				if (lead) {
					if (bytes.byteLength === 0) continue;
					if (bytes[0] !== 0x0a) {
						misplaced = true;
						break;
					}
					lead = false;
					bytes = bytes.subarray(1);
					following?.();
				}
				pending =
					pending.byteLength === 0 ? bytes : Buffer.concat([pending, bytes]);
				for (;;) {
					const newline = pending.indexOf(0x0a);
					if (newline === -1) break;
					delivered += newline + 1;
					const line = pending.subarray(0, newline).toString("utf8");
					pending = pending.subarray(newline + 1);
					yield { line, offset: delivered };
				}
			}
		} catch (failure: unknown) {
			throw this.#streamLost(failure, delivered);
		} finally {
			// A consumer that stopped early lets go of the stream here; one that
			// read to the end finds it already over, and this does nothing.
			stream.kill();
		}
		if (misplaced) {
			stream.ended.catch(() => undefined);
			throw new HostLinkFailure(
				"journal_truncated",
				`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) のジャーナルが、DevHub が読み終えた ${String(fromOffset)} バイト目で行を終えていません。切り詰められたか置き換えられました`,
				fromOffset,
			);
		}
		let end;
		try {
			end = await stream.ended;
		} catch (failure: unknown) {
			if (cancel.isCancelled) return;
			throw this.#streamLost(failure, delivered);
		}
		if (cancel.isCancelled) return;
		if (end.code === STREAM_EXIT.hostOver && end.signal === null) {
			// The host is over, so the journal is final: whatever `tail` had not
			// passed on yet is read once, to the end, and the stream is done.
			const rest = await this.#readFrom(delivered + pending.byteLength);
			const tail = Buffer.concat([pending, rest]);
			let start = 0;
			for (;;) {
				const newline = tail.indexOf(0x0a, start);
				if (newline === -1) break;
				delivered += newline + 1 - start;
				yield {
					line: tail.subarray(start, newline).toString("utf8"),
					offset: delivered,
				};
				start = newline + 1;
			}
			if (start < tail.byteLength) {
				delivered += tail.byteLength - start;
				yield {
					line: tail.subarray(start).toString("utf8"),
					offset: delivered,
				};
			}
			return;
		}
		throw this.#streamFailure(end.code, end.signal, end.stderr, delivered);
	}

	/**
	 * One line into the CLI's stdin, and into `in.log` after `afterOffset`:
	 * the journal offset the caller had read when it wrote, which is what lets
	 * a replay put the line back where it was written.
	 *
	 * Writes run one at a time, in the order they were asked for: a line
	 * longer than `PIPE_BUF` is not written atomically, and two of them at
	 * once could interleave into two lines that are neither. The line must not
	 * contain a newline — that is the framing, and a caller that has one in a
	 * line has not encoded it.
	 */
	write(line: string, afterOffset: number): Promise<void> {
		if (line.includes("\n")) {
			throw new Error(
				"a line written to an Agent host must not contain a newline",
			);
		}
		if (!Number.isSafeInteger(afterOffset) || afterOffset < 0) {
			throw new Error(`${String(afterOffset)} is not a journal offset`);
		}
		const next = this.#writes.then(async () => {
			await this.#input(
				WRITE_SCRIPT,
				"devhub-agent-write",
				`${String(afterOffset)} ${line}\n`,
				"行を受け取りませんでした",
			);
		});
		// Only the order is kept here; the failure itself is `next`'s, and it
		// goes to the caller that asked for this write.
		this.#writes = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	/**
	 * Have the host start its CLI again as `cli` — its whole argv, in place of
	 * the one the host was started with (its environment stays) — and the
	 * lines of `mark` in the journal between the two CLIs' output
	 * (`RESTART_SCRIPT`). Resolves once the old CLI has been told to
	 * stop; the mark in the journal is how the caller learns the new one
	 * started. In order with the writes, like one of them.
	 *
	 * The argv may be anything an argv can hold — a profile's own prompt,
	 * many lines long — and goes to the host as `argvWords` frames it. The mark's lines are journal lines, so none of them may
	 * contain a newline, as a written line may not.
	 */
	restart(cli: RestartedCli, mark: readonly string[]): Promise<void> {
		if (mark.length === 0) throw new Error("a restart's mark has no line");
		if (mark.some((line) => line.includes("\n"))) {
			throw new Error("a restart's mark line must not contain a newline");
		}
		const argv = [cli.file, ...cli.args];
		const words = argvWords(argv);
		const next = this.#writes.then(async () => {
			await this.#input(
				RESTART_SCRIPT,
				"devhub-agent-restart",
				`${String(argv.length)}\n${words}${mark.map((line) => `${line}\n`).join("")}`,
				"CLI を再び始めませんでした",
			);
		});
		this.#writes = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	/**
	 * Make ready for a host started in this one's place (`REPLACE_SCRIPT`,
	 * "Replacing a host" in `hostScript.ts`): the mark is left for the next
	 * host to put in the journal, and the old host's processes are written
	 * down for it to stop — when the system names the process at the recorded
	 * pid as this directory's host (`identified`); otherwise nothing will be
	 * signalled (`unidentified`). In order with the writes. Signals nothing
	 * itself: whoever starts the next host closes this one's pane.
	 */
	beginReplacement(
		mark: readonly string[],
	): Promise<(typeof REPLACED)[keyof typeof REPLACED]> {
		if (mark.length === 0) throw new Error("a restart's mark has no line");
		if (mark.some((line) => line.includes("\n"))) {
			throw new Error("a restart's mark line must not contain a newline");
		}
		const next = this.#writes.then(async () => {
			const said = (
				await this.#input(
					REPLACE_SCRIPT,
					"devhub-agent-replace",
					mark.map((line) => `${line}\n`).join(""),
					"代わりのホストを迎える準備ができませんでした",
				)
			)
				.toString("utf8")
				.trim();
			if (said === REPLACED.identified || said === REPLACED.unidentified)
				return said;
			throw new HostLinkFailure(
				"unreadable",
				`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) は、記録した pid が誰のプロセスかを答えませんでした: ${JSON.stringify(said)}`,
				undefined,
			);
		});
		this.#writes = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	/** The host was not replaced after all: it is as it was (`UNREPLACE_SCRIPT`). */
	async abandonReplacement(): Promise<void> {
		await this.#input(
			UNREPLACE_SCRIPT,
			"devhub-agent-unreplace",
			"",
			"元の状態に戻せませんでした",
		);
	}

	/** Run one of the host's input scripts with `stdin`; its refusals are `HostLinkFailure`s. */
	async #input(
		script: string,
		name: string,
		stdin: string,
		refused: string,
	): Promise<Buffer> {
		const result = await this.#exec(
			{
				argv: ["/bin/sh", "-c", script, name, this.#directory],
				stdin: Buffer.from(stdin, "utf8"),
				deadline: OperationDeadline.in(this.#writeTimeoutMs),
				cancel: new CancellationToken(),
				limits: limits("書き込み", this.#directory),
			},
			"write_failed",
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) は${refused}`,
		);
		if (result.code === 0) return result.stdout;
		const said = `${lastLine(result.stderr)}${machineNote(this.#runtime.where)}`;
		if (result.code === REAP_EXIT.leftRunning) {
			throw new HostLinkFailure(
				"left_running",
				`${result.stderr.toString("utf8").trim().split("\n").join("; ")}${machineNote(this.#runtime.where)}`,
				undefined,
			);
		}
		if (result.code === WRITE_EXIT.hostGone) {
			throw new HostLinkFailure("host_gone", said, undefined);
		}
		if (result.code === WRITE_EXIT.notInPlace) {
			throw new HostLinkFailure("not_in_place", said, undefined);
		}
		if (result.code === WRITE_EXIT.stateMissing) {
			throw new HostLinkFailure(
				"state_missing",
				stateMissing(
					this.#directory,
					this.#runtime.where,
					lastLine(result.stderr),
				),
				undefined,
			);
		}
		throw new HostLinkFailure(
			"write_failed",
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) は${refused} (exit ${String(result.code ?? result.signal)}): ${lastLine(result.stderr)}`,
			undefined,
		);
	}

	/**
	 * How long the journal is now, in bytes (0 when there is none yet): how
	 * far a DevHub attaching again has to replay before it is following live.
	 */
	async journalSize(): Promise<number> {
		const result = await this.#read(
			'[ -f "$1/out" ] || { echo 0; exit 0; }; exec wc -c < "$1/out"',
			[],
			limits("ジャーナルの大きさ", this.#directory),
			"ジャーナルの大きさの読み取り",
		);
		this.#answered(result, "ジャーナルの大きさ");
		const size = Number(result.stdout.toString("utf8").trim());
		return Number.isSafeInteger(size) && size >= 0 ? size : 0;
	}

	/**
	 * How long the Agent has sat as a DevHub attaching again finds it, by the
	 * host machine's own clock (so a remote host's clock being off does not
	 * matter); undefined when there is no journal yet.
	 */
	async lastActivity(): Promise<LastActivity | undefined> {
		const result = await this.#read(
			LAST_ACTIVITY_SCRIPT,
			[],
			limits("ジャーナルの経過時間", this.#directory),
			"ジャーナルの経過時間の読み取り",
		);
		this.#answered(result, "ジャーナルの経過時間");
		const text = result.stdout.toString("utf8").trim();
		if (text === "") return undefined;
		const [journal, idle, ...rest] = text.split("\n");
		const unreadable = () =>
			new HostLinkFailure(
				"unreadable",
				`ジャーナルの経過時間 (${machinePrefix(this.#runtime.where)}${this.#directory}) が DevHub の書いた形ではありません: ${JSON.stringify(text)}`,
				undefined,
			);
		const journalAge = Number(journal);
		if (!Number.isSafeInteger(journalAge) || rest.length > 0)
			throw unreadable();
		if (idle === undefined)
			return { journalAge: Math.max(0, journalAge), idle: undefined };
		const match = /^(\d+) (-?\d+)$/u.exec(idle);
		if (match === null) throw unreadable();
		return {
			journalAge: Math.max(0, journalAge),
			idle: {
				offset: Number(match[1]),
				age: Math.max(0, Number(match[2])),
			},
		};
	}

	/**
	 * Record, by the host's clock, that the conversation became idle at journal
	 * offset `offset`, `agoSeconds` ago: what `lastActivity` gives a DevHub
	 * attaching again, which neither the CLI's later lines nor DevHub's own
	 * writes move.
	 */
	async markIdle(offset: number, agoSeconds: number): Promise<void> {
		const result = await this.#read(
			MARK_IDLE_SCRIPT,
			[String(offset), String(Math.max(0, Math.round(agoSeconds)))],
			limits("待機の記録", this.#directory),
			"エージェントが待機に入った時刻の記録",
			"write_failed",
		);
		if (result.code === 0) return;
		throw new HostLinkFailure(
			"write_failed",
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) に、エージェントが待機に入った時刻を記録できませんでした: ${lastLine(result.stderr)}`,
			undefined,
		);
	}

	/** Every line DevHub has written to this host, in order, each with the offset it followed. */
	async sentLog(): Promise<readonly SentRecord[]> {
		const result = await this.#read(
			SENT_LOG_SCRIPT,
			[],
			limits("入力ログ", this.#directory),
			"入力ログの読み取り",
		);
		if (result.code === WRITE_EXIT.stateMissing) {
			throw new HostLinkFailure(
				"state_missing",
				stateMissing(
					this.#directory,
					this.#runtime.where,
					lastLine(result.stderr),
				),
				undefined,
			);
		}
		this.#answered(result, "入力ログ");
		const text = result.stdout.toString("utf8");
		if (text.length === 0) return [];
		if (!text.endsWith("\n")) {
			throw new HostLinkFailure(
				"unreadable",
				`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) の入力ログが行の途中で終わっています`,
				undefined,
			);
		}
		return text
			.slice(0, -1)
			.split("\n")
			.map((entry, index) => {
				const match = /^(\d+) /u.exec(entry);
				if (match === null) {
					throw new HostLinkFailure(
						"unreadable",
						`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) の入力ログの ${String(index + 1)} 行目にジャーナルの位置がありません`,
						undefined,
					);
				}
				return {
					afterOffset: Number(match[1]),
					line: entry.slice(match[0].length),
				};
			});
	}

	/**
	 * How the host ended, for a host that is no longer running.
	 *
	 * Asked once, after its session is gone. A host that is still running
	 * when this is asked is a caller that got the order wrong, and it throws
	 * rather than guessing an ending that has not happened.
	 */
	async ending(): Promise<HostEnding> {
		const result = await this.#read(
			ENDING_SCRIPT,
			[],
			limits("終わり方", this.#directory),
			"終わり方の読み取り",
		);
		this.#answered(result, "終わり方");
		const text = result.stdout.toString("utf8");
		const newline = text.indexOf("\n");
		const verdict = newline === -1 ? text : text.slice(0, newline);
		const stderrTail = newline === -1 ? "" : text.slice(newline + 1);
		if (verdict === "missing") {
			throw new HostLinkFailure(
				"state_missing",
				`ホストの状態 (${machinePrefix(this.#runtime.where)}${this.#directory}) がありません`,
				undefined,
			);
		}
		if (verdict === "running") {
			throw new HostLinkFailure(
				"host_running",
				`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) はまだ動いているため、終わり方はまだありません`,
				undefined,
			);
		}
		if (verdict === "vanished") return { kind: "vanished", stderrTail };
		const written = verdict.startsWith("exit ") ? verdict.slice(5) : undefined;
		if (written === "host") return { kind: "host_failed", stderrTail };
		if (written !== undefined && /^\d+$/u.test(written)) {
			return { kind: "exited", code: Number(written), stderrTail };
		}
		throw new HostLinkFailure(
			"unreadable",
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) が DevHub の読めない終わり方を書きました: ${JSON.stringify(verdict)}`,
			undefined,
		);
	}

	/** The journal from a byte offset to its end, for a host that is over. */
	async #readFrom(offset: number): Promise<Buffer> {
		const result = await this.#read(
			'exec tail -c "+$2" -- "$1/out"',
			[String(offset + 1)],
			limits("ジャーナル", posix.join(this.#directory, "out")),
			"ジャーナルの末尾の読み取り",
		);
		this.#answered(result, "ジャーナル");
		return result.stdout;
	}

	/**
	 * Run one of the host's small scripts outside the input pipe: a read of its
	 * files, or DevHub's own record (`markIdle`, a write, `code`). `doing` is
	 * what for, as a failure says it ("入力ログの読み取り").
	 */
	#read(
		script: string,
		extra: readonly string[],
		bounds: ExecLimits,
		doing: string,
		code: "read_failed" | "write_failed" = "read_failed",
	): Promise<ExecResult> {
		return this.#exec(
			{
				argv: [
					"/bin/sh",
					"-c",
					script,
					"devhub-agent-read",
					this.#directory,
					...extra,
				],
				deadline: OperationDeadline.in(HOST_READ_TIMEOUT_MS),
				cancel: new CancellationToken(),
				limits: bounds,
			},
			code,
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) で${doing}ができませんでした`,
		);
	}

	/** Every command a link runs on its machine: the machine's failure is the link's (`linkFailure`). */
	async #exec(
		request: ExecRequest,
		code: "read_failed" | "write_failed",
		said: string,
	): Promise<ExecResult> {
		try {
			return await this.#runtime.exec(request);
		} catch (failure: unknown) {
			throw linkFailure(failure, code, said);
		}
	}

	/** A read that did not answer is a failure in the machine's own words. */
	#answered(result: ExecResult, what: string): void {
		if (result.code === 0) return;
		throw new HostLinkFailure(
			"unreadable",
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) の${what}を読めませんでした: ${lastLine(result.stderr)}`,
			undefined,
		);
	}

	/**
	 * The stream failed before it ended by itself: lost, or, when the machine
	 * refused it for a sign-in that stands, that (`machineFailure`).
	 */
	#streamLost(failure: unknown, offset: number): HostLinkFailure {
		return new HostLinkFailure(
			machineFailure(failure) === "sign_in" ? "sign_in_failed" : "stream_lost",
			`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) のジャーナルを見失いました: ${describe(failure)}`,
			offset,
			{ cause: failure },
		);
	}

	#streamFailure(
		code: number | null,
		signal: string | null,
		stderr: Buffer,
		offset: number,
	): HostLinkFailure {
		// The three it stops with itself are in its own words; anything else
		// (ssh's 255, a signal) in whatever said so last.
		const said = streamSaid(stderr);
		switch (code) {
			case STREAM_EXIT.truncated:
				return new HostLinkFailure(
					"journal_truncated",
					`${said}${machineNote(this.#runtime.where)}`,
					offset,
				);
			case STREAM_EXIT.notStarted:
				return new HostLinkFailure(
					"host_not_started",
					`${said}${machineNote(this.#runtime.where)}`,
					offset,
				);
			case STREAM_EXIT.stateMissing:
				return new HostLinkFailure(
					"state_missing",
					stateMissing(this.#directory, this.#runtime.where, said),
					offset,
				);
			default: {
				const last = lastLine(stderr);
				return new HostLinkFailure(
					"stream_lost",
					`エージェントホスト (${machinePrefix(this.#runtime.where)}${this.#directory}) のジャーナルが止まりました (${code === null ? `signal ${String(signal)}` : `exit ${String(code)}`})${last.length === 0 ? "" : `: ${last}`}`,
					offset,
				);
			}
		}
	}
}
