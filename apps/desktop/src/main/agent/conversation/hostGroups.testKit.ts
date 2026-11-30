/**
 * The hosts a test starts, as process groups that are always reaped.
 *
 * A host is its own process group, so that a hang-up reaches it and the CLI
 * under it as tmux's does. `spawnHostGroup` is the only way a test here
 * starts one and `reapHostGroups` (from `afterEach`) the only way it ends one:
 * the whole group, whether or not the host itself had exited, since the CLI
 * can outlive it. A run cut short never reaches `afterEach`, so each group
 * also gets `watch-group.sh`, which kills it once this process is gone.
 */

import {
	spawn,
	type ChildProcess,
	type SpawnOptions,
} from "node:child_process";
import { fileURLToPath } from "node:url";

const WATCH_GROUP = fileURLToPath(
	new URL("../../../../test/harness/watch-group.sh", import.meta.url),
);

const started: ChildProcess[] = [];

/** `file args` as its own process group. */
export function spawnHostGroup(
	file: string,
	args: readonly string[],
	options: Omit<SpawnOptions, "detached" | "stdio"> = {},
): ChildProcess {
	const host = spawn(file, [...args], {
		...options,
		stdio: "ignore",
		detached: true,
	});
	if (host.pid === undefined) {
		throw new Error(`${file} did not start`);
	}
	spawn("/bin/sh", [WATCH_GROUP, String(process.pid), String(host.pid)], {
		stdio: "ignore",
		detached: true,
	}).unref();
	started.push(host);
	return host;
}

/** Every group started so far is gone. */
export function reapHostGroups(): void {
	for (const host of started.splice(0)) {
		try {
			process.kill(-(host.pid as number), "SIGKILL");
		} catch (error) {
			// Not a swallow: a group that is already gone is the state this
			// exists to reach. Anything else is a real failure.
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
		}
	}
}
