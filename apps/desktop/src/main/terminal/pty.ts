/**
 * The one place DevHub opens a pseudo-terminal, on `node-pty`. It is an N-API
 * addon that ships prebuilt binaries for every platform DevHub runs on, so the
 * same file loads in Electron and in plain Node, and nothing is compiled at
 * install. It is required rather than imported so that a module that only names
 * these types does not load the addon.
 */

import type { TerminalSize } from "../../ipc/terminal.js";
import type { CommandSpec } from "./childRun.js";
import { cleanSpawnArgs } from "./cleanSpawn.js";
import { ownSshRuns } from "./ownSsh.js";
import { createRequire } from "node:module";

type NodePtyModule = Pick<typeof import("node-pty"), "spawn">;

let cached: NodePtyModule | undefined;

/**
 * A failure here is not recoverable and must not become a terminal that
 * silently never starts: the install or the package is incomplete, and the
 * caller surfaces it.
 */
export function nodePty(): NodePtyModule {
	// Spelled `require("node-pty")` so that packaging's import scan
	// (scripts/package-nightly.py) sees the dependency.
	const require = createRequire(import.meta.url);
	cached ??= require("node-pty") as NodePtyModule;
	return cached;
}

/**
 * What to open a pseudo-terminal on, on this machine: for a PTY on a host, its
 * `ssh`.
 */
export interface PtyLaunch
	extends TerminalSize,
		Pick<CommandSpec, "file" | "args" | "env" | "hub" | "ownSsh"> {
	readonly cwd: string;
	/**
	 * Run on plain pipes, not a terminal: a tmux control client, whose
	 * commands a terminal would echo and cut at its line length. A machine
	 * that wraps the launch (an SSH host) opens no terminal for it either.
	 */
	readonly pipes?: boolean;
}

export interface Pty {
	readonly pid: number;
	onData(listener: (bytes: Uint8Array) => void): void;
	/** `exitCode` is absent when the platform reported none. */
	onExit(listener: (exitCode?: number) => void): void;
	write(bytes: Uint8Array): void;
	resize(size: TerminalSize): void;
	kill(): void;
	pause(): void;
	resume(): void;
}

export type PtyFactory = (launch: PtyLaunch) => Pty;

/**
 * What a machine would open on _this_ machine for a PTY of its own, said
 * without opening it: the pty host (`main/ptyHost/`) starts it, while the rules
 * for starting one stay the machine's (`Runtime.ptyPlan`).
 */
export interface PtyPlan {
	readonly launch: PtyLaunch;
	/**
	 * Once the PTY has ended or was never opened, to give back what it held (an
	 * SSH session slot). Idempotent.
	 */
	ended(): void;
}

/**
 * A DevHub launched from inside a tmux pane must create and inspect its own
 * server, and its client must not believe it is nesting inside the one DevHub
 * was started from.
 */
export function notNested(
	base: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
	const env = { ...base };
	delete env["TMUX"];
	delete env["TMUX_PANE"];
	return env;
}

/**
 * The bundled tmux ships its terminfo entry (`TERMINFO_ENTRIES`,
 * scripts/build_tmux.py).
 */
const CLIENT_TERM = "xterm-256color";

/**
 * What the attached client's environment says of its terminal, the same
 * whatever DevHub was launched from: inheriting a `TERM` (`dumb`, or a Ghostty-
 * or WezTerm-specific value) can make tmux refuse the client outright, or
 * describe capabilities the page does not have.
 *
 * `TERM` names a terminfo entry that must exist on any machine (a `*-direct`
 * entry does not), and `COLORTERM` says the 24-bit colour terminfo cannot
 * express: tmux reads it from the attaching client and adds the `RGB` feature
 * for that client on its own.
 */
export function terminalEnvironment(
	base: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
	const env: Record<string, string | undefined> = { ...base };
	env.TERM = CLIENT_TERM;
	env.COLORTERM = "truecolor";
	return env;
}

/**
 * node-pty is asked for UTF-8 text rather than raw bytes on purpose: the
 * `encoding` option also decides whether the tty is opened with `IUTF8`, and
 * without that flag the line discipline erases a multi-byte character one byte
 * at a time. The bytes the wire carries are encoded again here.
 */
export const openPty: PtyFactory = (launch) => {
	// On Linux node-pty's prebuilt child marks descriptors close-on-exec one by
	// one and stops at the first closed one above 15 (it is built without
	// close_range), so one of Electron's that is not close-on-exec (17 and 18 in
	// a utility process) above a gap was inherited by the PTY's program, whenever
	// the gap was there when it forked.
	const { file, args } = cleanSpawnArgs(launch);
	const process_ = nodePty().spawn(file, [...args], {
		name: CLIENT_TERM,
		cwd: launch.cwd,
		cols: launch.cols,
		rows: launch.rows,
		env: launch.env,
	});
	ownSshRuns(launch.ownSsh, process_.pid, (ended) => process_.onExit(ended));
	return {
		get pid() {
			return process_.pid;
		},
		onData(listener) {
			process_.onData((data) => listener(Buffer.from(data, "utf8")));
		},
		onExit(listener) {
			process_.onExit((event) => listener(event.exitCode));
		},
		write(bytes) {
			process_.write(Buffer.from(bytes));
		},
		resize(size) {
			process_.resize(size.cols, size.rows, {
				width: size.pixelWidth,
				height: size.pixelHeight,
			});
		},
		kill() {
			process_.kill();
		},
		pause() {
			process_.pause();
		},
		resume() {
			process_.resume();
		},
	};
};
