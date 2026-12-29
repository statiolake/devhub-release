/**
 * How a script of DevHub's starts the `devhub` command so that it reaches
 * this DevHub: the variables the command reads, by their one spelling, and
 * the shell line that sets them. The command reads the same names in Go
 * (`cli/devhub.go`); `cli/testdata/known.json` holds the two to one table.
 */

import type { MachineId } from "../../model/machineId.js";
import { shellQuote } from "../../model/shellQuote.js";
import { PROFILE_ENVIRONMENT_VARIABLE } from "../../model/profile.js";

/** The variables the `devhub` command reads. */
export const DEVHUB_VARIABLES = {
	/** The socket the running DevHub answers on. */
	controlSocket: "DEVHUB_CONTROL_SOCKET",
	/**
	 * Which way DevHub is reached from there, and so what to say when it is
	 * not (`ssh:<host>`: over a forwarded socket). Never sent.
	 */
	machine: "DEVHUB_MACHINE",
	/**
	 * The variable a pane says which Workspace it belongs to with.
	 *
	 * It is set once, on the session, at the moment DevHub creates it — because
	 * that is the moment DevHub already knows the answer, and because a tmux
	 * pane's environment is the one thing a shell, an editor spawned by `git
	 * commit` and an Agent's child process all inherit identically.
	 *
	 * Deliberately *per session*, not per terminal. Two terminals of one Workspace
	 * are one origin because they are one window, which is the whole claim.
	 *
	 * Absent is the honest "unknown", not a default: a `devhub` run from a login
	 * shell or from a script has no origin, and the containing-Workspace rule is
	 * what answers for it. See `routeOpen` in `route.ts`. Its value is
	 * `model/paneOrigin.ts`'s.
	 */
	origin: "DEVHUB_ORIGIN",
	/** How DevHub is started when nothing answers: a JSON array of words. */
	launchCommand: "DEVHUB_LAUNCH_COMMAND",
} as const;

/** What a script knows of the DevHub its `devhub` is to reach. */
export interface DevhubReached {
	readonly controlSocket: string;
	readonly machine?: MachineId;
	/** `""`: no pane's, whatever the script inherited. */
	readonly origin?: string;
	/** The profile what `launchCommand` starts runs under. */
	readonly profile?: string;
	/**
	 * How to start this DevHub when nothing is listening on the socket.
	 *
	 * Recorded rather than worked out by the CLI, because only the running app
	 * knows how it was itself started — from a bundle the Finder can open, or
	 * from a checkout by a script. See `launchCommandFor` in `install.ts`.
	 */
	readonly launchCommand?: readonly string[];
}

/**
 * The shell line that becomes `binary` with `words`, reaching `reached`.
 * `words` are shell text as they stand (`"$@"`, an option), quoted by
 * whoever writes them; everything else is quoted here.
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
