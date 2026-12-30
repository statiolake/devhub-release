/**
 * One tmux command, run: its environment, how long it may take and how much it
 * may say, and its failure in tmux's words.
 */

import type {
	ExecLimits,
	ExecResult,
	Runtime,
	TmuxProgram,
	MachineCommand,
} from "../runtime/runtime.js";
import {
	MAX_OUTPUT_BYTES,
	definedEnvironment,
	shapeFailure,
	type OperationDeadline,
	serverReach,
} from "./command.js";
import {
	PortFailure,
	portFailure,
	type SocketName,
	type CancellationToken,
	isTimedOut,
} from "./ports.js";
import { notNested, terminalEnvironment } from "./pty.js";
import { cutTo } from "../../model/cutText.js";
import { programWhy, STDERR_KEPT } from "../../model/programSaid.js";
import { shellQuoteArgv } from "../../model/shellQuote.js";
import { limitLength } from "../../model/amounts.js";
import { succeeded } from "../../model/endedWords.js";

/**
 * The most a tmux command can be, in bytes, as `tmuxCommandBytes` counts them.
 *
 * A tmux client sends its command to the server as one imsg, and an imsg is at
 * most `MAX_IMSGSIZE` (16384) bytes, its 16-byte header and the 4-byte
 * `struct msg_command` included; the rest is the argv after the global options,
 * each argument with its NUL. Over it the client refuses before the server sees
 * anything: `command too long` past 16380, `failed to send command` between
 * that and this (tmux 3.7c, `client.c` and `imsg_create`; measured by bisection
 * against the tmux DevHub ships: 16364 sent, 16365 refused).
 */
export const TMUX_COMMAND_LIMIT = 16_364;

export function tmuxCommandBytes(command: readonly string[]): number {
	return command.reduce(
		(total, argument) => total + Buffer.byteLength(argument, "utf8") + 1,
		0,
	);
}

const MAX_STDERR_LINE = 200;

/** More than this is a failure, not cut short (`ExecOverflow` says why). */
const TMUX_LIMITS: ExecLimits = {
	stdoutBytes: MAX_OUTPUT_BYTES,
	stderrBytes: STDERR_KEPT,
	overflow: {
		kind: "fail",
		failure: () => shapeFailure("more output than DevHub will read"),
	},
};

/**
 * The command's name, for a diagnostic. Several commands sharing one client
 * queue are named by the one the queue is for: the first that is not there for
 * it (`new-session` after the `history-limit` it is made with, `send-keys` after
 * the `copy-mode` it is taken out of).
 */
export function tmuxSubcommand(args: readonly string[]): string {
	const first = args.findIndex((argument) => !argument.startsWith("-"));
	const names = args.filter((_, at) => at === first || args[at - 1] === ";");
	return (
		names.find((name) => name !== "set-option" && name !== "copy-mode") ??
		names[0] ??
		"tmux"
	);
}

function tmuxRefusal(subcommand: string, stderr: Buffer): PortFailure {
	const said = cutTo(programWhy(stderr), MAX_STDERR_LINE);
	const [why, whyShown] =
		said === "" ? ["", ""] : [`: ${said}`, `（tmux: ${said}）`];
	return portFailure("failed", {
		reason: {
			message: `tmux \`${subcommand}\` failed${why || "."}`,
			shown: `tmux の ${subcommand} が失敗しました${whyShown}。`,
		},
	});
}

/**
 * A timeout, told which command fell silent and how long DevHub waited. One
 * already described, by a nested command, is passed through: a diagnostic names
 * the command that actually stopped answering, not the outermost one.
 */
function tmuxSilence(
	error: unknown,
	subcommand: string,
	deadline: OperationDeadline,
): unknown {
	if (!isTimedOut(error) || error.reason !== undefined) return error;
	return portFailure("timed_out", {
		cause: error,
		reason: {
			message: `tmux \`${subcommand}\` did not answer within ${limitLength(deadline.budgetMs, "en")}`,
			shown: `tmux の ${subcommand} が ${limitLength(deadline.budgetMs)}以内に応答しませんでした。`,
		},
	});
}

/**
 * Every caller reads `success` itself, as a non-zero exit is sometimes an
 * answer (`noServer`), and raises `refusal` when it decides it was a failure:
 * lazy, because a refusal is rare and a `PortFailure` captures a stack.
 *
 * A socket that cannot be used throws instead, so that no caller reads it as a
 * foreign server's answer.
 */
export interface TmuxOutput extends ExecResult {
	readonly success: boolean;
	readonly noServer: boolean;
	/** `serverReach`'s `server_lost`; `noServer` is true too. */
	readonly serverLost: boolean;
	refusal(): PortFailure;
}

export interface TmuxClientOptions {
	readonly host: Runtime;
	readonly tmux: TmuxProgram;
	/** `runtimes.tmux_args`, each one DevHub passes on. */
	readonly args: readonly string[];
	/** The home on that machine: every client's working directory. */
	readonly home: string;
	readonly environment: Readonly<Record<string, string | undefined>>;
	/** The PATH a pane gets, over the machine's; undefined when it is that. */
	readonly panePath: (base: string | undefined) => string | undefined;
	/** The server on `socket` went away under `command`, and DevHub was not ending it. */
	readonly serverLost: (socket: SocketName, command: readonly string[]) => void;
}

/** A tmux client to be started on a PTY or a pipe of its own. */
export interface AttachedClient extends MachineCommand {
	readonly cwd: string;
}

export class TmuxClient {
	private readonly args: readonly string[];
	/**
	 * The sockets whose server DevHub may itself have ended: a command that ends
	 * something (`kill-*`) is under way there, or has been and no command has
	 * succeeded there since. A server going away under a command there may be the
	 * end DevHub gave it (`serverReach`), and is not reported as a death; a
	 * command that succeeds afterwards shows the server outlived the kill.
	 */
	private readonly endingOn = new Map<
		SocketName,
		{ underWay: number; settled: boolean }
	>();

	constructor(private readonly o: TmuxClientOptions) {
		// `-u`: without a UTF-8 locale, as on a host whose ssh carries none, tmux
		// writes each of the control characters DevHub separates its answers with
		// as `_`.
		this.args = ["-u", ...o.args];
	}

	/** Whether a server gone from `socket` may be DevHub's own ending of it. */
	mayHaveEnded(socket: SocketName): boolean {
		return this.endingOn.has(socket);
	}

	/** Throws the sentence for why there is none. */
	executable(): Extract<TmuxProgram, { kind: "resolved" }> {
		if (this.o.tmux.kind === "unavailable") {
			throw portFailure("unavailable", { reason: this.o.tmux.reason });
		}
		return this.o.tmux;
	}

	async run(
		socket: SocketName,
		args: readonly string[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
		/** What the client reads (`source-file -`; `serverEnvironmentSource` says why). */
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

	/** A program beside the server, not tmux (`ps`, a script). */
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
	 * Every tmux DevHub runs goes through here, where the subcommand and tmux's
	 * own words are both known: each failure is worded here.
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
				// Not the Workspace's folder, which may have been deleted: a pane's
				// folder is tmux's own `-c`.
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
		const success = succeeded(answer);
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

	/** This machine's, with the PATH a pane here gets (`PaneTools.path`). */
	environment(): Record<string, string | undefined> {
		const env = notNested({
			...this.o.environment,
			...(this.o.tmux.kind === "resolved" ? this.o.tmux.environment : {}),
		});
		const pane = this.o.panePath(env["PATH"]);
		if (pane !== undefined) env["PATH"] = pane;
		return env;
	}

	attached(socket: SocketName, session: string): AttachedClient {
		return {
			file: this.executable().path,
			args: [...this.args, "-L", socket, "attach-session", "-t", session],
			cwd: this.o.home,
			env: definedEnvironment(terminalEnvironment(this.environment())),
		};
	}

	personCommand(socket: SocketName, args: readonly string[]): string {
		const tmux = this.o.tmux.kind === "resolved" ? this.o.tmux.path : "tmux";
		return shellQuoteArgv([tmux, ...this.args, "-L", socket, ...args]);
	}
}
