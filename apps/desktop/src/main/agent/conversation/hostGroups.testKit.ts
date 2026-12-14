/**
 * The hosts a test starts, as process groups that are always reaped.
 *
 * A host is its own process group, so that a hang-up reaches it and the CLI
 * under it as tmux's does. `spawnHostGroup` is the only way a test here
 * starts one and `reapHostGroups` (from `afterEach`) the only way it ends one:
 * the whole group, whether or not the host itself had exited, since the CLI
 * can outlive it. A run cut short never reaches `afterEach`, so each group
 * also gets a watcher (`ownedProcess.testKit.ts watch`), which kills it once
 * this process is gone. Both signal the group only while it is still the one
 * started (`ownedProcess.testKit.ts`): its id may have gone to another
 * process by then.
 */

import {
	spawn,
	type ChildProcess,
	type SpawnOptions,
} from "node:child_process";
import { fileURLToPath } from "node:url";
import {
	groupToken,
	identify,
	ownGroup,
	processToken,
	signalGroup,
	type OwnedGroup,
} from "../../ownedProcess.testKit.js";

const KIT = fileURLToPath(
	new URL("../../ownedProcess.testKit.ts", import.meta.url),
);

const started = new Map<ChildProcess, OwnedGroup>();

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
	const group = ownGroup(host);
	spawn(
		process.execPath,
		[
			KIT,
			"watch",
			processToken(identify(process.pid), process.pid),
			groupToken(group),
		],
		{
			stdio: "ignore",
			detached: true,
			env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
		},
	).unref();
	started.set(host, group);
	return host;
}

/** What tmux does to a session's pane on `kill-session`: a hang-up to the host's group. */
export function hangUpHostGroup(host: ChildProcess): void {
	const group = started.get(host);
	if (group === undefined) throw new Error("not a host spawnHostGroup started");
	if (!signalGroup(group, "SIGHUP"))
		throw new Error(
			`the host's group ${String(group.pgid)} is gone: nothing to hang up`,
		);
}

/** Every group started so far is gone. */
export function reapHostGroups(): void {
	for (const group of started.values()) signalGroup(group, "SIGKILL");
	started.clear();
}
