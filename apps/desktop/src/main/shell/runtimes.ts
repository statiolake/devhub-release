/**
 * Where the configured runtime names lead on this machine: the middle of the
 * three facts the Settings window shows (configured, resolved, effective),
 * which conflated make "I set it and nothing happened" unexplainable.
 */

import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type {
	ResolvedPrograms,
	ConfiguredProgram,
} from "../../model/configuredProgram.js";
import { isRunnable } from "../runtime/runnable.js";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { RuntimeConfig } from "../../model/configTables/runtimes.js";
import { bundledTmuxPath } from "../terminal/bundledTmux.js";
import { expandHome } from "../../model/homePath.js";
import { childEnvironment } from "./loginEnvironment.js";
import { isAbsolutePath, pathFolders } from "../../model/pathNames.js";

/**
 * Look one configured program up, the way a shell would.
 *
 * An Agent profile's `command` too: left a bare name for tmux to resolve, it is
 * searched for on another PATH than DevHub's own programs, and `codex` fails
 * where `tmux` works.
 */
export async function resolveExecutable(
	value: string,
	searchPath: string,
): Promise<ConfiguredProgram> {
	const expanded = expandHome(value, homedir());
	if (isAbsolutePath(expanded)) {
		return isRunnable(expanded)
			? { kind: "absolute_path", value: expanded }
			: {
					kind: "unavailable",
					configured: value,
					lookup: { kind: "explicit", path: expanded },
				};
	}
	// Kept whether the lookup succeeds or not: on failure they are the whole
	// diagnostic (`Runtime.resolveProgram`). A relative one would be found from
	// wherever DevHub was started.
	const directories = pathFolders(searchPath).filter(isAbsolutePath);
	for (const directory of directories) {
		const candidate = join(directory, expanded);
		if (isRunnable(candidate)) {
			return { kind: "absolute_path", value: candidate };
		}
	}
	return {
		kind: "unavailable",
		configured: value,
		lookup: { kind: "path", directories },
	};
}

/**
 * Look every configured runtime, and the terminals' shell, up in `searchPath`:
 * the login shell's PATH (`loginEnvironment.ts`), never defaulted to
 * `process.env.PATH`, which depends on how the app was started.
 */
export async function resolveRuntimes(
	runtimes: RuntimeConfig,
	terminalShell: string,
	searchPath: string,
): Promise<ResolvedPrograms> {
	const [shell, git, op, tmux] = await Promise.all([
		resolveExecutable(
			terminalShell ||
				(childEnvironment()["SHELL"] ?? userInfo().shell ?? "/bin/sh"),
			searchPath,
		),
		resolveExecutable(runtimes.git, searchPath),
		resolveExecutable(runtimes.op, searchPath),
		// Not configured and not looked up: DevHub's own.
		resolveExecutable(bundledTmuxPath(), ""),
	]);
	return { shell, git, op, tmux };
}

export async function resolveAgentPrograms(
	profiles: readonly Pick<ConfiguredAgentProfile, "id" | "command">[],
	searchPath: string,
): Promise<Readonly<Record<string, ConfiguredProgram>>> {
	return Object.fromEntries(
		await Promise.all(
			profiles.map(
				async ({ id, command }) =>
					[id, await resolveExecutable(command, searchPath)] as const,
			),
		),
	);
}
