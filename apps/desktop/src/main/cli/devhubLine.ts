/**
 * How a script of DevHub's starts the `devhub` command so that it reaches this
 * DevHub. The command reads the same variables in Go (`cli/devhub.go`);
 * `cli/testdata/known.json` holds the two to one table.
 */

import type { MachineId } from "../../model/machineId.js";
import { shellQuote } from "../../model/shellQuote.js";
import { PROFILE_ENVIRONMENT_VARIABLE } from "../../model/profile.js";

export const DEVHUB_VARIABLES = {
	controlSocket: "DEVHUB_CONTROL_SOCKET",
	/**
	 * Which way DevHub is reached from there, and so what to say when it is
	 * not (`ssh:<host>`: over a forwarded socket). Never sent.
	 */
	machine: "DEVHUB_MACHINE",
	/**
	 * The variable a pane says which Workspace it belongs to with
	 * (`model/paneOrigin.ts`).
	 *
	 * Set once, on the tmux session, as DevHub creates it: a pane's environment is
	 * the one thing a shell, an editor spawned by `git commit` and an Agent's
	 * child process all inherit identically. Per session, not per terminal: two
	 * terminals of one Workspace are one origin because they are one window
	 * (`routeOpen`, `route.ts`).
	 */
	origin: "DEVHUB_ORIGIN",
	/** A JSON array of words. */
	launchCommand: "DEVHUB_LAUNCH_COMMAND",
} as const;

/** What a script knows of the DevHub its `devhub` is to reach. */
export interface DevhubReached {
	readonly controlSocket: string;
	readonly machine?: MachineId;
	/** `""`: no pane's, whatever the script inherited. */
	readonly origin?: string;
	readonly profile?: string;
	/** `launchCommandFor` (`install.ts`) says it. */
	readonly launchCommand?: readonly string[];
}

/**
 * `words` are shell text as they stand (`"$@"`, an option), quoted by whoever
 * writes them; everything else is quoted here.
 */
export function devhubLine(
	reached: DevhubReached,
	binary: string,
	words: string,
): string {
	const { launchCommand } = reached;
	const set: readonly (readonly [string, string | undefined])[] = [
		[DEVHUB_VARIABLES.controlSocket, reached.controlSocket],
		[DEVHUB_VARIABLES.machine, reached.machine],
		[DEVHUB_VARIABLES.origin, reached.origin],
		[PROFILE_ENVIRONMENT_VARIABLE, reached.profile],
		[
			DEVHUB_VARIABLES.launchCommand,
			launchCommand === undefined ? undefined : JSON.stringify(launchCommand),
		],
	];
	return [
		...set.flatMap(([name, value]) =>
			value === undefined ? [] : [`${name}=${shellQuote(value)}`],
		),
		`exec ${shellQuote(binary)} ${words}`,
	].join(" \\\n");
}
