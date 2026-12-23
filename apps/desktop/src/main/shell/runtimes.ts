/**
 * What the configured runtime names actually resolve to on this machine.
 *
 * The Settings window shows three columns for each runtime — configured,
 * resolved, effective — because they are three different facts and conflating
 * them is how "I set it and nothing happened" becomes unexplainable. This file
 * produces the middle one: it looks the configured value up the way a shell
 * would, and says `unavailable` when it is not there rather than assuming it is.
 */

import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { RuntimeConfig } from "../../model/configTables/runtimes.js";
import { bundledTmuxPath } from "../terminal/bundledTmux.js";
import type {
	SettingsResolvedRuntimeConfigWire,
	SettingsResolvedRuntimeWire,
	SettingsRuntimeHealthWire,
} from "../../ipc/settings.js";
import { expandHome } from "../../model/homePath.js";
import { childEnvironment } from "./loginEnvironment.js";

async function isExecutableFile(path: string): Promise<boolean> {
	try {
		if (!(await stat(path)).isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * Look one configured program up, the way a shell would.
 *
 * Exported because an Agent profile's `command` is the same kind of fact as
 * `runtimes.git`: a name a person wrote, which has to become a path on this
 * machine before anything can run it. Leaving the profile's command as a bare
 * name and letting tmux resolve it is what made `codex` fail while `tmux`
 * worked — two different search paths for two things DevHub launches the same
 * way. One resolver, one PATH, one answer.
 */
export async function resolveExecutable(
	value: string,
	searchPath: string,
): Promise<SettingsResolvedRuntimeWire> {
	const expanded = expandHome(value, homedir());
	if (isAbsolute(expanded)) {
		return (await isExecutableFile(expanded))
			? { kind: "absolute_path", value: expanded }
			: {
					kind: "unavailable",
					configured: value,
					lookup: { kind: "explicit", path: expanded },
				};
	}
	// The directories are kept whether the lookup succeeds or not: on failure
	// they are the whole diagnostic, and a search nobody can see is a search
	// nobody can correct.
	const directories = searchPath
		.split(delimiter)
		.filter((directory) => directory.length > 0);
	for (const directory of directories) {
		const candidate = join(directory, expanded);
		if (await isExecutableFile(candidate)) {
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
 * Look every configured runtime, and the terminals' shell (`terminal.shell`), up
 * in `searchPath`.
 *
 * `searchPath` is not defaulted to `process.env.PATH`. A DevHub launched from
 * Finder has `launchd`'s four-entry PATH and nothing a developer installed, so
 * a default that quietly used it would make this resolution depend on how the
 * app happened to be started — the exact bug this signature exists to prevent.
 * The caller passes the PATH from the launch environment (see
 * `loginEnvironment.ts`), which is the same PATH the terminals and agents get.
 */
export async function resolveRuntimes(
	runtimes: RuntimeConfig,
	terminalShell: string,
	searchPath: string,
): Promise<SettingsResolvedRuntimeConfigWire> {
	const [shell, git, op, tmux] = await Promise.all([
		// None named is the login shell, which a terminal starts then.
		resolveExecutable(
			terminalShell ||
				(childEnvironment()["SHELL"] ?? userInfo().shell ?? "/bin/sh"),
			searchPath,
		),
		resolveExecutable(runtimes.git, searchPath),
		resolveExecutable(runtimes.op, searchPath),
		// Not configured and not looked up: DevHub's own (`bundledTmux.ts`).
		resolveExecutable(bundledTmuxPath(), ""),
	]);
	return { shell, git, op, tmux };
}

/** The same of each Agent profile's command, by the profile's id. */
export async function resolveAgentPrograms(
	profiles: readonly { readonly id: string; readonly command: string }[],
	searchPath: string,
): Promise<Readonly<Record<string, SettingsResolvedRuntimeWire>>> {
	return Object.fromEntries(
		await Promise.all(
			profiles.map(
				async ({ id, command }) =>
					[id, await resolveExecutable(command, searchPath)] as const,
			),
		),
	);
}

export function runtimeHealth(
	resolved: SettingsResolvedRuntimeConfigWire,
): SettingsRuntimeHealthWire {
	const health = (value: SettingsResolvedRuntimeWire) =>
		value.kind === "unavailable"
			? ("unavailable" as const)
			: ("healthy" as const);
	return {
		shell: health(resolved.shell),
		git: health(resolved.git),
		tmux: health(resolved.tmux),
		inspectionAvailable: true,
	};
}
