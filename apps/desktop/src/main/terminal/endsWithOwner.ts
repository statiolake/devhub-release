/**
 * What this process started for an answer ends when this process does,
 * however it does: quit, crashed, or killed outright.
 *
 * A program run for its answer has nobody to answer once whoever asked is
 * gone, and one that waits (a login shell whose profile asks something) would
 * wait for ever. A process that is killed can end nothing itself, so each
 * process that starts such programs has one watcher: an `sh` that is told what
 * to end over a pipe, and ends it at the pipe's end, which is the kernel's to
 * say. It is started before the first program, in a session of its own, so that
 * what kills its owner's group does not reach it. Each program is named to it
 * by itself, on that pipe, before it runs (`devhub-exec-clean --held`): it
 * holds the pipe open until it has, so an owner killed the moment it started
 * one leaves it as little as one killed later.
 *
 * What is meant to outlive DevHub (the tmux server, an Agent's host) is
 * started into a session of its own by the program that starts it, and is in
 * no group named here.
 */

import { endedAs } from "../../model/endedWords.js";
import { spawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

import { failureText } from "../../model/failure.js";
import { AGAIN_MS, killGroup, TIMES } from "./groupEnd.js";
import { cleanSpawnArgs, heldSpawnArgs } from "./cleanSpawn.js";
import type { CommandSpec } from "./childRun.js";

/**
 * `+ <target>` and `- <target>`, a line each: `kill`'s own, a group's negative.
 * The held are a set: a target is told by its program and again to a watcher
 * started anew, and one that never came to run is let go without being held.
 * A group is killed as `killGroup` does it, which nothing is left to run:
 * again until it is gone, for one signal can miss a process being started.
 */
export const WATCH = `held=" "
while read -r op id; do
  case "$op$held" in
    +*" $id "*) ;;
    +*) held="$held$id " ;;
    -*" $id "*) held="\${held%%" $id "*} \${held#*" $id "}" ;;
  esac
done
for time in ${Array.from({ length: TIMES }, (_, time) => String(time + 1)).join(" ")}; do
  again=
  for id in $held; do
    kill -s KILL -- "$id" && case $id in -*) again="$again $id" ;; esac
  done 2>/dev/null
  held=$again
  [ -n "$held" ] || break
  sleep ${String(AGAIN_MS / 1000)}
done`;

/** What the watcher is to end. */
const held = new Set<string>();
let watcher: Socket | undefined;

function startWatcher(): Socket {
	const program = cleanSpawnArgs(
		"/bin/sh",
		["-c", WATCH, "devhub-ends-with-owner"],
		"/",
		{},
	);
	const child = spawn(program.file, [...program.args], {
		cwd: "/",
		env: {},
		stdio: ["pipe", "ignore", "ignore"],
		detached: true,
	});
	// A pipe of a child's is a socket (Node's own), which alone can be let go of.
	const pipe = child.stdin as Socket;
	const gone = (why: string): void => {
		if (watcher !== pipe) return;
		watcher = undefined;
		console.warn(
			`[devhub] what ends the programs DevHub leaves behind ${why}; the next program starts it again`,
		);
	};
	child.on("error", (error) =>
		gone(`could not be started: ${failureText(error)}`),
	);
	child.on("exit", (code, signal) =>
		gone(`ended (${endedAs({ code, signal })})`),
	);
	pipe.on("error", (error) => gone(`stopped reading: ${failureText(error)}`));
	// Neither keeps its owner running.
	child.unref();
	pipe.unref();
	for (const target of held) pipe.write(`+ ${target}\n`);
	return pipe;
}

/** A program to run for its answer. */
export interface HeldProgram
	extends Pick<CommandSpec, "file" | "args" | "env"> {
	readonly cwd?: string | undefined;
	/**
	 * What ends with this process: `group`, the program with all it started, in
	 * a group of its own; `alone`, one that has to stay in this process's
	 * session.
	 */
	readonly what: "group" | "alone";
	/** A descriptor of this process's that is the program's 3. */
	readonly third?: number;
}

type Outputs = {
	readonly stdout: Readable;
	readonly stderr: Readable;
};

/**
 * Start `program`, its output on pipes, to end when this process ends unless
 * it is over by then. One that cannot be started says so as `spawn` does.
 */
export function spawnWithOwner(
	program: HeldProgram,
	stdin: "pipe",
): ChildProcess & Outputs & { readonly stdin: Writable };
export function spawnWithOwner(
	program: HeldProgram,
	stdin: "pipe" | "ignore",
): ChildProcess & Outputs;
export function spawnWithOwner(
	program: HeldProgram,
	stdin: "pipe" | "ignore",
): ChildProcess {
	const { file, args, cwd, what } = program;
	const env = program.env as NodeJS.ProcessEnv;
	if (watcher?.writable !== true) watcher = startWatcher();
	const own = [
		stdin,
		"pipe",
		"pipe",
		...(program.third === undefined ? [] : [program.third]),
	] as const;
	const told = watcher.writable
		? heldSpawnArgs(file, args, cwd, env, { fd: own.length, what })
		: undefined;
	const child = spawn(told?.file ?? file, [...(told?.args ?? args)], {
		cwd,
		env,
		stdio: told === undefined ? [...own] : [...own, watcher],
		detached: what === "group",
	});
	// It could not be started, which its `error` says.
	if (child.pid === undefined) return child;
	const target = `${what === "group" ? "-" : ""}${String(child.pid)}`;
	held.add(target);
	if (told === undefined) watcher.write(`+ ${target}\n`);
	// `close`, not `exit`: what holds its pipes is still at its answer.
	child.once("close", () => {
		held.delete(target);
		watcher?.write(`- ${target}\n`);
	});
	return child;
}

/** End `child`, which leads its own group (`detached`), and all of that, now (`killGroup`). */
export function endGroup(child: Pick<ChildProcess, "pid" | "kill">): void {
	if (child.pid === undefined) return;
	killGroup(child.pid, {
		kill: (pid, signal) => process.kill(pid, signal),
		// It does not keep this process running.
		later: (act, ms) => setTimeout(act, ms).unref(),
		refused: () => child.kill("SIGKILL"),
	});
}
