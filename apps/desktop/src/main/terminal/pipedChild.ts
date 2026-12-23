/**
 * A program started in this process to be spoken with for as long as both like
 * (one run for its answer is `spawnWithOwner`'s, `endsWithOwner.ts`):
 * with nothing of this process's open but its stdio (`cleanSpawn.ts`), in a
 * process group of its own, so what it forks ends with it, and told of where
 * it is an ssh of DevHub's (`ownSsh.ts`).
 */

import { spawn, type ChildProcess } from "node:child_process";
import type { CommandSpec } from "./childRun.js";
import { cleanSpawnArgs } from "./cleanSpawn.js";
import { ownSshRuns } from "./ownSsh.js";

export function spawnPiped(
	spec: Pick<CommandSpec, "file" | "args" | "cwd" | "env" | "ownSsh">,
): ChildProcess {
	const program = cleanSpawnArgs(spec.file, spec.args, spec.cwd, spec.env);
	const child = spawn(program.file, [...program.args], {
		cwd: spec.cwd,
		env: spec.env as NodeJS.ProcessEnv,
		stdio: ["pipe", "pipe", "pipe"],
		detached: true,
	});
	ownSshRuns(spec.ownSsh, child.pid, (ended) => child.once("exit", ended));
	return child;
}
