/**
 * One tmux command, run: the client every tmux DevHub runs is, the
 * environment it runs in, how long it may take and how much it may say, and
 * what its failure is, in tmux's words. A server that goes away under a
 * command DevHub did not end it with is told of here (`serverLost`).
 */

import type { ExecLimits, Runtime, ExecResult } from "../runtime/runtime.js";
import {
	type ResolvedExecutable,
	MAX_OUTPUT_BYTES,
	MAX_STDERR_BYTES,
	shapeFailure,
	type OperationDeadline,
	serverReach,
} from "./command.js";
import {
	PortFailure,
	portFailure,
	type SocketName,
	type CancellationToken,
} from "./ports.js";
import { notNested, terminalEnvironment } from "./pty.js";
import type { Reason } from "../../model/refusal.js";
import { programWhy } from "../../model/programSaid.js";
import { shellQuote } from "../../model/shellQuote.js";

/**
 * The most a tmux command can be, in bytes: what `tmuxCommandBytes` counts.
 *
 * A tmux client sends its command to the server as one imsg, and an imsg is
 * at most `MAX_IMSGSIZE` (16384) bytes, its 16-byte header and the 4-byte
 * `struct msg_command` included; the rest is the argv after the global
 * options, each argument with its NUL. Over it the client refuses before the
 * server sees anything: `command too long` past 16380, `failed to send
 * command` between that and this (tmux 3.7c, `client.c` and `imsg_create`;
 * measured by bisection against the tmux DevHub ships: 16364 sent, 16365
 * refused).
 *
 * So nothing whose size the person decides — a charter, a system prompt, a
 * profile's arguments — is put on a tmux command line: a session's command is
 * a file (`launchScripts.ts`), and this is the guard that says so when something
 * else is (`TmuxClient.run`).
 */
export const TMUX_COMMAND_LIMIT = 16_364;

/** The bytes a tmux client sends for `command` (`TMUX_COMMAND_LIMIT`). */
export function tmuxCommandBytes(command: readonly string[]): number {
	return command.reduce(
		(total, argument) => total + Buffer.byteLength(argument, "utf8") + 1,
		0,
	);
}

/**
 * A configured executable, or the sentence saying why there is none.
 *
 * The reason travels with the absence rather than being re-derived at the
 * point of failure: by the time a pane refuses to attach, the search that
 * failed is many frames away, and a refusal that cannot name it is a refusal
 * nobody can act on.
 */
export type RuntimeExecutable =
	| { readonly kind: "resolved"; readonly value: ResolvedExecutable }
	| { readonly kind: "unavailable"; readonly reason: Reason };

const MAX_STDERR_LINE = 200;

/**
 * How much of an answer tmux is allowed to give, and what an over-long one is.
 *
 * A failure, not a truncation: what tmux answers is *identity* — a session
 * list cut off halfway is not a shorter list of sessions, it is a wrong one,
 * and DevHub would go on to act on the difference. The sentence is composed in
 * tmux's own vocabulary because tmux is the only thing this cap is ever
 * applied to.
 */
const TMUX_LIMITS: ExecLimits = {
	stdoutBytes: MAX_OUTPUT_BYTES,
	stderrBytes: MAX_STDERR_BYTES,
	overflow: {
		kind: "fail",
		failure: () => shapeFailure("more output than DevHub will read"),
	},
};

/**
 * What tmux was asked to do, in the word a diagnostic should use.
 *
 * The command's name, after any flags: `kill-session`, `capture-pane`, `list-sessions`.
 * Several commands sharing one client queue are named by the one the queue is
 * for: the first that is not an option set for it (`new-session` after the
 * `history-limit` it is made with).
 */
export function tmuxSubcommand(args: readonly string[]): string {
	const first = args.findIndex((argument) => !argument.startsWith("-"));
	const names = args.filter((_, at) => at === first || args[at - 1] === ";");
	return names.find((name) => name !== "set-option") ?? names[0] ?? "tmux";
}

/** How long a diagnostic says DevHub waited, in seconds and without noise. */
function seconds(milliseconds: number): string {
	return String(Math.round(milliseconds / 100) / 10);
}

/** The refusal a non-zero exit of this subcommand raises. */
function tmuxRefusal(subcommand: string, stderr: Buffer): PortFailure {
	const said = programWhy(stderr.toString("utf8")).slice(0, MAX_STDERR_LINE);
	return portFailure("failed", {
		reason:
			said === ""
				? {
						message: `tmux \`${subcommand}\` failed.`,
						shown: `tmux の ${subcommand} が失敗しました。`,
					}
				: {
						message: `tmux \`${subcommand}\` failed: ${said}`,
						shown: `tmux の ${subcommand} が失敗しました（tmux: ${said}）。`,
					},
	});
}

/**
 * A timeout, told which command fell silent and how long DevHub waited.
 *
 * Only one that has not already been described: a `timed_out` raised further
 * in — by a nested command that was already named — is its own answer and is
 * passed through unchanged, so a diagnostic names the command that actually
 * stopped answering rather than the outermost one.
 */
function tmuxSilence(
	error: unknown,
	subcommand: string,
	deadline: OperationDeadline,
): unknown {
	if (
		!(error instanceof PortFailure) ||
		error.code !== "timed_out" ||
		error.reason !== undefined
	) {
		return error;
	}
	return portFailure("timed_out", {
		cause: error,
		reason: {
			message: `tmux \`${subcommand}\` did not answer within ${seconds(deadline.budgetMs)} s`,
			shown: `tmux の ${subcommand} が ${seconds(deadline.budgetMs)} 秒以内に応答しませんでした。`,
		},
	});
}

/**
 * One tmux command's result, with the refusal it would raise.
 *
 * The refusal is built at the one place that knows both what was asked for and
 * what tmux said about it; a throw site forty lines away knows neither. Every
 * caller reads `success` itself — a non-zero exit is sometimes an answer
 * rather than a failure (`noServer`) — and raises this when it decides the
 * exit really was a failure.
 *
 * A client that never reached a server because its socket cannot be used is
 * not a result at all: the client throws that failure instead of returning
 * one, so no caller can read it as a foreign server's answer.
 *
 * Lazy, because a refusal is rare and a `PortFailure` captures a stack.
 */
export interface TmuxOutput extends ExecResult {
	/** It ended with 0. */
	readonly success: boolean;
	/** The command failed because there is no server (`serverReach`). */
	readonly noServer: boolean;
	/**
	 * Of those, the server was there and went away under the command
	 * (`serverReach`'s `server_lost`).
	 */
	readonly serverLost: boolean;
	refusal(): PortFailure;
}

/**
 * The variables that have a value, which is all an environment ever is.
 *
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

export interface TmuxClientOptions {
	/** The machine tmux runs on. */
	readonly host: Runtime;
	readonly tmux: RuntimeExecutable;
	/** The configured `runtimes.tmux_args`, each one DevHub passes on. */
	readonly args: readonly string[];
	/** The client's working directory: the home on that machine. */
	readonly home: string;
	/** The machine's own environment. */
	readonly environment: Readonly<Record<string, string | undefined>>;
	/** What this tmux needs besides (`TmuxTerminalRuntimeOptions.tmuxEnvironment`). */
	readonly ownEnvironment: Readonly<Record<string, string>>;
	/** The PATH a pane gets, over the machine's; undefined when it is that. */
	readonly panePath: (base: string | undefined) => string | undefined;
	/** The server on `socket` went away under `command`, and DevHub was not ending it. */
	readonly serverLost: (socket: SocketName, command: readonly string[]) => void;
}

/** A tmux client to be started on a PTY or a pipe of its own. */
export interface AttachedClient {
	readonly file: string;
	readonly args: readonly string[];
	/** The home on the machine it runs on. */
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
}

export class TmuxClient {
	private readonly args: readonly string[];
	/**
	 * The sockets whose server DevHub may itself have ended: a command that
	 * ends something (`kill-*`) is under way there, or has been and no command
	 * has succeeded there since. Ending the last session ends the server, so
	 * a server going away under a command there may be the end DevHub gave
	 * it, and is not reported as a death; a command that succeeds afterwards
	 * shows the server outlived the kill.
	 */
	private readonly endingOn = new Map<
		SocketName,
		{ underWay: number; settled: boolean }
	>();

	constructor(private readonly o: TmuxClientOptions) {
		// `-u`: tmux's answers are DevHub's protocol (its separators are
		// control characters), and a tmux that finds no UTF-8 locale — a host
		// whose ssh carries none — writes each of them as `_`.
		this.args = ["-u", ...o.args];
	}

	/** Whether a server gone from `socket` may be DevHub's own ending of it. */
	mayHaveEnded(socket: SocketName): boolean {
		return this.endingOn.has(socket);
	}

	executable(): ResolvedExecutable {
		if (this.o.tmux.kind === "unavailable") {
			throw portFailure("unavailable", { reason: this.o.tmux.reason });
		}
		return this.o.tmux.value;
	}

	async run(
		socket: SocketName,
		args: readonly string[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
		/** What the client reads (`source-file -`): never argv, which `ps` shows. */
		stdin?: Uint8Array,
	): Promise<TmuxOutput> {
		const ending = tmuxSubcommand(args).startsWith("kill-");
		const before = this.endingOn.get(socket);
		if (ending) {
			this.endingOn.set(socket, {
				underWay: (before?.underWay ?? 0) + 1,
				settled: false,
			});
		}
		const vouched = !ending && before === undefined;
		const afterEveryKill = !ending && before?.settled === true;
		let output: TmuxOutput;
		try {
			output = await this.send(
				["-L", socket],
				args,
				this.environment(),
				cancel,
				deadline,
				stdin,
			);
		} finally {
			const now = this.endingOn.get(socket);
			if (ending && now !== undefined) {
				now.underWay -= 1;
				now.settled = now.underWay === 0;
			}
		}
		const after = this.endingOn.get(socket);
		if (
			!ending &&
			output.success &&
			after !== undefined &&
			after.settled &&
			afterEveryKill
		) {
			// Started after every kill there had ended, and the server answered.
			this.endingOn.delete(socket);
		}
		if (output.serverLost && vouched) this.o.serverLost(socket, args);
		return output;
	}

	/**
	 * `command` in a client that starts the server on `socket` when there is
	 * none, from the configuration at `config` and with `environment`, which
	 * becomes the new server's global one.
	 */
	async starting(
		socket: SocketName,
		config: string,
		environment: Readonly<Record<string, string>>,
		command: readonly string[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<TmuxOutput> {
		return this.send(
			["-f", config, "-L", socket],
			command,
			environment,
			cancel,
			deadline,
		);
	}

	/**
	 * A program beside the server, on its machine and in the environment its
	 * clients run in (`ps`, a script): not tmux.
	 */
	exec(
		argv: readonly string[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<ExecResult> {
		return this.o.host.exec({
			argv,
			cwd: this.o.home,
			env: this.environment(),
			deadline,
			cancel,
			limits: TMUX_LIMITS,
		});
	}

	/**
	 * The one choke point every tmux DevHub runs goes through.
	 *
	 * Both halves of "what went wrong" are known here and only here — the
	 * subcommand, from the argv about to be run, and tmux's own words, from the
	 * stderr that comes back — so both halves of the diagnostic are composed
	 * here: a timeout is named on the way out, a socket tmux could not use is
	 * thrown on the way out (`serverReach`), and a refusal is carried on the
	 * result for whichever caller decides the exit was a failure.
	 *
	 * `command` is what the client sends the server — the argv after the
	 * global options — and one over `TMUX_COMMAND_LIMIT` is refused here, by
	 * size, rather than run for tmux to refuse it as `command too long`.
	 */
	private async send(
		options: readonly string[],
		command: readonly string[],
		env: Readonly<Record<string, string | undefined>>,
		cancel: CancellationToken,
		deadline: OperationDeadline,
		stdin?: Uint8Array,
	): Promise<TmuxOutput> {
		const subcommand = tmuxSubcommand(command);
		const bytes = tmuxCommandBytes(command);
		if (bytes > TMUX_COMMAND_LIMIT) {
			throw portFailure("failed", {
				technical: `tmux \`${subcommand}\` would be ${bytes} bytes, over the ${TMUX_COMMAND_LIMIT} bytes a tmux command can carry, so DevHub did not send it`,
			});
		}
		const answer = await this.o.host
			.exec({
				argv: [this.executable().path, ...this.args, ...options, ...command],
				// The client's working directory must stay usable even when a
				// workspace has been deleted; session creation still receives its
				// target root through tmux's explicit `-c` argument.
				cwd: this.o.home,
				env,
				...(stdin === undefined ? {} : { stdin }),
				deadline,
				cancel,
				limits: TMUX_LIMITS,
			})
			.catch((error: unknown) => {
				throw tmuxSilence(error, subcommand, deadline);
			});
		const success = answer.code === 0;
		const reach = success ? undefined : serverReach(answer.stderr);
		if (reach?.kind === "socket_unusable") throw reach.failure;
		return {
			...answer,
			success,
			noServer: reach?.kind === "no_server" || reach?.kind === "server_lost",
			serverLost: reach?.kind === "server_lost",
			refusal: () => tmuxRefusal(subcommand, answer.stderr),
		};
	}

	/**
	 * The client's environment: this machine's, and what a pane here must get.
	 *
	 * Two things are true of every tmux client DevHub starts, so both are said
	 * here and nowhere else.
	 *
	 * It is not nested in the tmux DevHub was launched from (`notNested`).
	 *
	 * And the PATH a pane DevHub creates will have is the *client's* PATH —
	 * tmux takes it from the client that created the session, over the server's
	 * environment and over `new-session -e` alike — so the pane's PATH is
	 * stated here, on the client, and not as a session variable that a pane
	 * will never read. See `PaneTools.path`.
	 */
	environment(): Record<string, string | undefined> {
		const env = notNested({
			...this.o.environment,
			...this.o.ownEnvironment,
		});
		const pane = this.o.panePath(env["PATH"]);
		if (pane !== undefined) env["PATH"] = pane;
		return env;
	}

	/**
	 * What a client attached to `session` for a PTY of DevHub's is started
	 * as: the same environment every other tmux client runs in — this
	 * machine's own, plus what the executable needs to be itself — with the
	 * terminal's own `TERM` and `COLORTERM` on it.
	 */
	attached(socket: SocketName, session: string): AttachedClient {
		return {
			file: this.executable().path,
			args: [...this.args, "-L", socket, "attach-session", "-t", session],
			cwd: this.o.home,
			env: definedEnvironment(terminalEnvironment(this.environment())),
		};
	}

	/** What a person types on this machine to run `args` on the server of `socket`. */
	personCommand(socket: SocketName, args: readonly string[]): string {
		const tmux =
			this.o.tmux.kind === "resolved" ? this.o.tmux.value.path : "tmux";
		return [tmux, ...this.args, "-L", socket, ...args]
			.map(shellQuote)
			.join(" ");
	}
}
