/**
 * Start a child with none of this process's descriptors but its stdio.
 *
 * On Linux Node's `spawn` (libuv) hands a child every descriptor that is not
 * close-on-exec (docs/decisions/processes.md, record 2), and Electron's
 * processes have such: main's `--remote-debugging-port` listening socket,
 * Chromium's shared-memory and snapshot files, a utility process's own channel.
 *
 * `devhub-exec-clean` (`native/execClean.c`) marks every descriptor above 2
 * close-on-exec and then execs the program in the same process, so the pid, the
 * process group, the pipes and the exit status are the program's own.
 *
 * On macOS libuv starts children with `posix_spawn` and
 * `POSIX_SPAWN_CLOEXEC_DEFAULT`, which inherits nothing but stdio already. The
 * helper is built there too, for `ownedSpawnArgs` and `heldSpawnArgs`.
 *
 * The program is looked up first, and one that cannot be found is started
 * directly, so that `spawn` reports it as an `ENOENT` error event rather than
 * as an exit status of 127.
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { isRunnable } from "../runtime/runnable.js";
import { nativeHelperPath } from "../shell/appRoot.js";
import {
	isAbsolutePath,
	isByPath,
	pathFolders,
} from "../../model/pathNames.js";

let helper: string | undefined | null = null;

/** `undefined` turns the wrapping off. For tests and bundles. */
export function setExecCleanHelper(path: string | undefined): void {
	helper = path;
}

function helperPath(): string | undefined {
	if (helper === null) {
		const built = nativeHelperPath("execClean");
		helper = existsSync(built) ? built : undefined;
	}
	return helper;
}

/** What `execvp` would run for `file`, or `undefined` when it would find nothing. */
export function executedFile({
	file,
	cwd,
	env,
}: Omit<ProgramStart, "args">): string | undefined {
	/** A relative one is under the folder the program starts in. */
	const whole = (path: string): string =>
		isAbsolutePath(path) ? path : resolve(cwd ?? process.cwd(), path);
	if (isByPath(file)) {
		const path = whole(file);
		return isRunnable(path) ? path : undefined;
	}
	for (const directory of pathFolders(env["PATH"])) {
		const path = join(whole(directory), file);
		if (isRunnable(path)) return path;
	}
	return undefined;
}

export interface SpawnArgs {
	readonly file: string;
	readonly args: readonly string[];
}

export interface ProgramStart extends SpawnArgs {
	/** Absent: this process's own. */
	readonly cwd?: string | undefined;
	readonly env: Readonly<Record<string, string | undefined>>;
}

/** To hand to `spawn`. */
export function cleanSpawnArgs(
	start: ProgramStart,
	platform: NodeJS.Platform = process.platform,
): SpawnArgs {
	return throughHelper(start, platform === "linux" ? [] : undefined);
}

/**
 * For a child that must not outlive `owner`, the process that spawns it, and
 * whose own way of noticing its owner's end cannot be relied on.
 *
 * A tmux control client (`tmux -C attach-session`) on pipes is meant to exit
 * when its stdin closes, but tmux reads that stdin only once the attach is
 * done, and a client the server still had output queued for when its reader
 * went is never let go: it stayed attached, at its size, after the pty host
 * that owned it had gone. With the helper the kernel ends it with its owner
 * (Linux's parent-death signal, a kqueue watchdog on macOS), SIGKILL of the
 * owner included.
 *
 * Elsewhere the child is started directly.
 */
export function ownedSpawnArgs(
	start: ProgramStart,
	owner: number = process.pid,
	platform: NodeJS.Platform = process.platform,
): SpawnArgs {
	return throughHelper(
		start,
		platform === "linux" || platform === "darwin"
			? ["--die-with", String(owner)]
			: undefined,
	);
}

/**
 * `group`: the program with all it started, in a group of its own. `alone`: one
 * that has to stay in this process's session.
 */
export type HeldExtent = "group" | "alone";

/** `undefined` where there is not both. */
function helperFor(start: ProgramStart) {
	const wrapper = helperPath();
	const program = wrapper === undefined ? undefined : executedFile(start);
	return wrapper === undefined || program === undefined
		? undefined
		: { wrapper, program };
}

/**
 * For a program that is to end with this process with all it started
 * (`endsWithOwner.ts`): `--held` tells the watcher on descriptor `fd` before
 * the program runs, and starts it clean but for the descriptors under `fd`.
 */
export function heldSpawnArgs(
	start: ProgramStart,
	held: { readonly fd: number; readonly what: HeldExtent },
): SpawnArgs | undefined {
	const helped = helperFor(start);
	if (helped === undefined) return undefined;
	const { wrapper, program } = helped;
	return {
		file: wrapper,
		args: [
			"--held",
			String(held.fd),
			held.what,
			program,
			start.file,
			...start.args,
		],
	};
}

/** Directly with no `flags` to tell the helper, or where there is none. */
function throughHelper(
	start: ProgramStart,
	flags: readonly string[] | undefined,
): SpawnArgs {
	const { file, args } = start;
	const helped = flags === undefined ? undefined : helperFor(start);
	if (flags === undefined || helped === undefined) return { file, args };
	const { wrapper, program } = helped;
	return { file: wrapper, args: [...flags, program, file, ...args] };
}
