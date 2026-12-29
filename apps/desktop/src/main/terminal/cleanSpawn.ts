/**
 * Start a child with none of this process's descriptors but its stdio.
 *
 * On Linux Node's `spawn` (libuv) forks and execs without closing what the
 * parent had open, so every descriptor of the parent's that is not
 * close-on-exec is inherited by the child and by its children. Electron's
 * processes have such descriptors: main's `--remote-debugging-port` listening
 * socket, Chromium's shared-memory and snapshot files, a utility process's own
 * channel. DevHub's tmux server is started by a short `tmux` command and
 * lives for days, so it held them all: the next DevHub could not bind the
 * debugging port while it lived (docs/decisions/processes.md, record 2).
 *
 * `devhub-exec-clean` (`native/execClean.c`) marks every descriptor above 2
 * close-on-exec and then execs the program in the same process, so the pid,
 * the process group, the pipes and the exit status are the program's own.
 * node-pty already does the same for the PTYs it opens.
 *
 * Only on Linux: on macOS libuv starts children with `posix_spawn` and
 * `POSIX_SPAWN_CLOEXEC_DEFAULT`, which inherits nothing but stdio already.
 * (The helper is built on macOS too, for `ownedSpawnArgs` and `heldSpawnArgs`.)
 * The program is looked up first, and a program that cannot be found is
 * started directly, so that `spawn` reports it the way it always has (an
 * `ENOENT` error event) rather than as an exit status of 127.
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

/** Where the helper is; `undefined` turns the wrapping off. For tests and bundles. */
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
	if (isByPath(file)) {
		const path = isAbsolutePath(file)
			? file
			: resolve(cwd ?? process.cwd(), file);
		return isRunnable(path) ? path : undefined;
	}
	for (const directory of pathFolders(env["PATH"])) {
		const path = join(
			isAbsolutePath(directory)
				? directory
				: resolve(cwd ?? process.cwd(), directory),
			file,
		);
		if (isRunnable(path)) return path;
	}
	return undefined;
}

/** A program to start, and its arguments. */
export interface SpawnArgs {
	readonly file: string;
	readonly args: readonly string[];
}

/** One with the folder and the environment it is to be started in. */
export interface ProgramStart extends SpawnArgs {
	/** Absent: this process's own. */
	readonly cwd?: string | undefined;
	readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * The `file` and `args` to hand `spawn` for `start`: through the helper
 * where that is needed and possible, as they are otherwise.
 */
export function cleanSpawnArgs(
	start: ProgramStart,
	platform: NodeJS.Platform = process.platform,
): SpawnArgs {
	return throughHelper(start, platform === "linux" ? [] : undefined);
}

/**
 * The `file` and `args` to hand `spawn` for a child that must not outlive
 * `owner`, the process that spawns it (this one, by default): through the
 * helper with `--die-with`, which also starts it clean (as `cleanSpawnArgs`).
 *
 * This is for children whose own way of noticing their owner's end cannot be
 * relied on. A tmux control client (`tmux -C attach-session`) on pipes is
 * meant to exit when its stdin closes, but tmux reads that stdin only once
 * the attach is done, and a client the server still had output queued for
 * when its reader went is never let go: it stayed attached, at its size,
 * after the pty host that owned it had gone (`native/execClean.c`). With the
 * helper the kernel ends it with its owner — Linux's parent-death signal, a
 * kqueue watchdog on macOS — SIGKILL of the owner included.
 *
 * Linux and macOS; elsewhere, without a helper, or for a program that cannot
 * be found, the child is started directly, as before.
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
 * What of a program ends with this process: `group`, the program with all it
 * started, in a group of its own; `alone`, one that has to stay in this
 * process's session.
 */
export type HeldExtent = "group" | "alone";

/**
 * The `file` and `args` to hand `spawn` for a program that is to end with this
 * process with all it started (`endsWithOwner.ts`): through the helper with
 * `--held`, which tells the watcher on descriptor `fd` before the program
 * runs, and starts it clean but for the descriptors under `fd`. `undefined`
 * where that cannot be: with no helper, or a program that cannot be found.
 */
export function heldSpawnArgs(
	start: ProgramStart,
	held: { readonly fd: number; readonly what: HeldExtent },
): SpawnArgs | undefined {
	const wrapper = helperPath();
	const program = wrapper === undefined ? undefined : executedFile(start);
	if (wrapper === undefined || program === undefined) return undefined;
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

/** Started by the helper, told `flags`; as it is with none to tell, where there is no helper, or no program the helper could run. */
function throughHelper(
	start: ProgramStart,
	flags: readonly string[] | undefined,
): SpawnArgs {
	const { file, args } = start;
	const wrapper = flags === undefined ? undefined : helperPath();
	const program = wrapper === undefined ? undefined : executedFile(start);
	if (flags === undefined || wrapper === undefined || program === undefined)
		return { file, args };
	return { file: wrapper, args: [...flags, program, file, ...args] };
}
