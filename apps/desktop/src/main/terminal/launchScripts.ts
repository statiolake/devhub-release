/**
 * A PTY's command, as the script its pane runs once: written before the PTY
 * is made, gone as it starts, and never on tmux's own command line.
 */

import { whyFailed } from "../runtime/machineScript.js";
import type { Runtime } from "../runtime/runtime.js";
import { secretReaderLines } from "../secrets/secretLaunch.js";
import { OperationDeadline } from "./command.js";
import type { OneShotFile, OneShotFiles } from "./oneShotFiles.js";
import {
	type AgentSessionCommand,
	portFailure,
	CancellationToken,
} from "./ports.js";
import type { TmuxClient } from "./tmuxClient.js";
import { machinePrefix } from "../../model/machineName.js";
import { shellQuote, shellQuoteArgv } from "../../model/shellQuote.js";
import { isBelowHome } from "../../model/homePath.js";

/**
 * The most one argument of a command can be, in bytes: Linux's
 * `MAX_ARG_STRLEN`, 32 pages with the NUL (measured: 131071 runs, 131072 is
 * `Argument list too long`). macOS has no limit of its own per argument, but
 * one rule for every machine is what a host on Linux needs, and a launch
 * past it is refused before anything is started (`LaunchScripts.write`) rather
 * than dying in its pane, where nothing says why.
 */
export const EXEC_ARGUMENT_LIMIT = 131_071;

/**
 * The script's first line: it removes itself, and if it cannot, it says so
 * and stops rather than run with its argv left on disk.
 */
const LAUNCH_SCRIPT_REMOVE = `rm -f -- "$0" || { echo "DevHub could not remove its launch script $0, so it did not start the command" >&2; exit 1; }`;

/**
 * The start of every launch script's name: a crash's leftovers are found by
 * it (`LaunchScripts.sweep`), and only this DevHub's (`tag`).
 */
export const LAUNCH_SCRIPT_PREFIX = "devhub-launch";

/**
 * What a session's pane runs for `command`, as the script `sh` reads: it
 * removes itself, then becomes the command (`exec`), so the pane's process is
 * the command itself (a PTY's `pid`, the process tree) and nothing of its
 * argv is left on disk once it runs.
 *
 * The command means what it meant when tmux was handed it directly, which is
 * tmux's own rule (`spawn.c`): one word with no arguments is a line for the
 * pane's shell, `$SHELL -c <word>` — so a profile's `command = "mytool
 * --flag"`, `~/bin/x` or `$HOME/bin/x` is expanded as it always was — and
 * a program with arguments is exec'd as it is. The shell is the one tmux
 * gives the pane: tmux sets `SHELL` to the session's `default-shell` after
 * every other variable, so there is no second answer to which shell it is.
 * No command is a terminal's shell, as a login shell: `shell`, the one the
 * person named (`terminal.shell`), looked up on the pane's own machine and
 * PATH, and its SHELL too; with none named, or none by that name there, which
 * is said in the terminal, their login shell as tmux gives it.
 *
 * tmux is how DevHub keeps a PTY, not a place the program is in: `TMUX` and
 * `TMUX_PANE`, which tmux sets after every other variable, are removed, so
 * a program does not take DevHub's server for one it may drive, and a
 * `tmux` typed in a terminal is the person's own.
 */
export function launchScriptText(
	command: AgentSessionCommand | undefined,
	shell = "",
): string {
	const exec =
		command === undefined
			? `exec "$SHELL" -l`
			: command.args.length === 0
				? `exec "$SHELL" -c ${shellQuote(command.file)}`
				: `exec ${shellQuoteArgv([command.file, ...command.args])}`;
	// Each secret is read here, after the script is gone and just before the
	// program starts, from the file `profileProcess` placed it in, which is
	// deleted as it is read (`secretReaderLines`).
	const secrets = secretReaderLines(command?.secrets ?? {});
	return [
		LAUNCH_SCRIPT_REMOVE,
		...secrets,
		"unset TMUX TMUX_PANE",
		...(command === undefined && shell !== "" ? namedShellLines(shell) : []),
		exec,
		"",
	].join("\n");
}

/** SHELL made the shell named `shell`, where this machine has it. */
function namedShellLines(shell: string): readonly string[] {
	const word = isBelowHome(shell)
		? `"$HOME"${shellQuote(shell.slice(1))}`
		: shellQuote(shell);
	const missing = `設定のシェル ${shell} がこのマシンにないため、ログインシェルを使います。`;
	return [
		`if named=$(command -v ${word}); then SHELL=$named; export SHELL`,
		`else printf '%s\\n' ${shellQuote(missing)}; fi`,
		"unset named",
	];
}

/** One command, written: what a pane is given to run. */
export interface LaunchScript {
	readonly file: OneShotFile;
	readonly argv: readonly string[];
}

export class LaunchScripts {
	/** The sweep of a crash's scripts, run once, before the first launch. */
	private swept: Promise<void> | undefined;

	constructor(
		private readonly o: {
			readonly files: OneShotFiles;
			/** Where `files` are, which the sweep looks in. */
			readonly directory: string;
			/** Whose they are (`TmuxTerminalRuntimeOptions.launchTag`). */
			readonly tag: string;
			/** `TmuxTerminalRuntimeOptions.shell`. */
			readonly shell: () => string;
			readonly client: TmuxClient;
			readonly timeoutMs: number;
			readonly host: Runtime;
			readonly reportAnomaly: (failure: unknown, what: string) => void;
		},
	) {}

	/**
	 * A session's command as its pane runs it: `/bin/sh` reading a script on
	 * this machine that is the command (`launchScriptText`).
	 *
	 * The command is never put on tmux's own command line, because that line
	 * is at most `TMUX_COMMAND_LIMIT` bytes and a command is as long as
	 * whatever it carries: an orchestrator's charter was over 55 KB, and its
	 * `new-session` was refused as `command too long`. Every session's
	 * command takes the same way, whatever its kind or size, on whichever
	 * machine it runs. Its environment stays on `-e`: that is the session's,
	 * and short.
	 *
	 * The script removes itself as it starts. DevHub removes it only when it
	 * knows the pane never will (`settle`), and a crash's leftovers are
	 * swept before the first launch (`sweep`).
	 */
	async write(command: AgentSessionCommand | undefined): Promise<LaunchScript> {
		for (const argument of command === undefined
			? []
			: [command.file, ...command.args]) {
			const bytes = Buffer.byteLength(argument, "utf8");
			if (bytes > EXEC_ARGUMENT_LIMIT) {
				throw portFailure("failed", {
					technical: `An argument of the command would be ${bytes} bytes, over the ${EXEC_ARGUMENT_LIMIT} bytes one argument can be, so DevHub did not start it`,
				});
			}
		}
		this.swept ??= this.sweep();
		await this.swept;
		const file = await this.o.files.create(
			`${LAUNCH_SCRIPT_PREFIX}-${this.o.tag}`,
			launchScriptText(command, this.o.shell()),
		);
		return { file, argv: ["/bin/sh", file.path] };
	}

	/**
	 * Remove this DevHub's launch scripts a crash left behind: written, and
	 * then DevHub or tmux gone before a pane read one. Only its own
	 * (`tag`), and only those over a minute old — a launch takes
	 * milliseconds, and another DevHub with the same tag on another Mac may be
	 * launching on this machine right now. A sweep that could not run is
	 * reported, and the launch goes on.
	 */
	private async sweep(): Promise<void> {
		try {
			const answer = await this.o.client.exec(
				[
					"find",
					this.o.directory,
					"-maxdepth",
					"1",
					"-type",
					"f",
					"-name",
					`${LAUNCH_SCRIPT_PREFIX}-${this.o.tag}-*`,
					"-mmin",
					"+1",
					"-exec",
					"rm",
					"-f",
					"{}",
					"+",
				],
				new CancellationToken(),
				OperationDeadline.in(this.o.timeoutMs),
			);
			if (answer.code !== 0) {
				throw new Error(whyFailed(answer));
			}
		} catch (failure: unknown) {
			this.o.reportAnomaly(
				failure,
				`${machinePrefix(this.o.host.names)}${this.o.directory} に残った起動用スクリプトの片付け`,
			);
		}
	}

	/**
	 * After a launch that failed: remove its script only when the pane is
	 * known not to have it (`taken` false). A pane that may have it removes
	 * it itself as it starts, and removing it first would stop that pane's
	 * command from starting; not knowing is left the same way, for the sweep.
	 */
	async settle(
		launch: LaunchScript,
		taken: boolean | undefined,
	): Promise<void> {
		if (taken === false) await this.o.files.discard(launch.file);
	}
}
