/**
 * DevHub's own files on a machine it is not running on: the `devhub` command's
 * shim and where it, the forwarded control socket and the `/devhub` skill go
 * (`SshRuntime.terminalLauncher`).
 */

import { LIVE_DIRECTORY } from "../runtime/machineHome.js";
import { skillFileIn } from "../../model/skillFile.js";
import type { MachineId } from "../../model/machineId.js";
import { devhubLine } from "../cli/devhubLine.js";
import { remoteProfileTag } from "../runtime/profileTag.js";
import { posix } from "node:path";
import { shellQuote, GENERATED } from "../../model/shellQuote.js";

/**
 * The `devhub` command DevHub puts on a host: a shim on the pane's PATH that
 * runs the app's own Go binary installed there (`ToolDelivery` `devhub`,
 * `docs/devhub-cli.md`), speaking DevHub's control protocol over the socket
 * that is reverse-forwarded onto the host. One front door and one protocol,
 * which is the thing `../cli/protocol.ts` opens by saying.
 */
export const REMOTE_CLI_NAME = "devhub";

/** Where the shim goes, under the tagged directory this DevHub owns there. */
export const REMOTE_CLI_DIRECTORY_PREFIX = "bin";

/**
 * The `devhub` a pane on another machine runs.
 *
 * Generated because it records the absolute facts the binary cannot discover
 * on its own — which install of it is this DevHub's, and the socket DevHub is
 * answering on over there. Written rather than exported through the
 * environment, because `DEVHUB_*` is a family a terminal is not supposed to
 * inherit.
 *
 * `DEVHUB_MACHINE` is the one thing this says that the local launcher does not
 * have to: it is which computer the paths typed into this pane are paths on,
 * and without it DevHub would match a host's `/srv/app` against a Workspace of
 * the same name here. There is no `DEVHUB_LAUNCH_COMMAND`, and its absence is
 * the truth rather than an omission — DevHub runs on the machine the window is
 * on, and nothing over here can start it.
 */
export function remoteCliScript(request: {
	/** The installed `devhub` binary on that machine. */
	readonly execPath: string;
	readonly socketPath: string;
	readonly machine: MachineId;
}): string {
	return [
		"#!/bin/sh",
		`${GENERATED} Written at every start: do not copy.`,
		"#",
		"# The paths below name one running DevHub, on the machine its window is",
		"# on, reached over a socket forwarded onto this one. They are rewritten",
		"# every time that DevHub starts.",
		`if [ ! -x ${shellQuote(request.execPath)} ]; then`,
		`\techo ${shellQuote(`devhub: ${request.execPath} is not there to run, so there is nothing here that can reach DevHub.`)} >&2`,
		"\texit 1",
		"fi",
		devhubLine(
			{ controlSocket: request.socketPath, machine: request.machine },
			request.execPath,
			'"$@"',
		),
		"",
	].join("\n");
}

/** Every path DevHub writes on a machine it is not running on. */
export interface RemoteTerminalPaths {
	/** `~/.devhub/terminal` — the one directory DevHub owns there. */
	readonly directory: string;
	/** Where DevHub's control socket is forwarded to. */
	readonly socket: string;
	/** The directory the `devhub` shim is in, and the one added to the pane PATH. */
	readonly cliBinDirectory: string;
	/** The shim itself. */
	readonly cli: string;
	/**
	 * The `/devhub` skill's root for Agents on that machine — the directory
	 * Claude's `--add-dir=` names; the SKILL.md is under
	 * `.claude/skills/devhub/`. Tagged like the bin directory, because the
	 * skill names that DevHub's `devhub` by its full path.
	 */
	readonly skillRoot: string;
	/** The SKILL.md itself. */
	readonly skillFile: string;
}

/** Where all of it goes on the far machine, from its `$HOME` and the control socket's tag. */
export function remoteTerminalPaths(request: {
	readonly home: string;
	readonly controlSocketPath: string;
}): RemoteTerminalPaths {
	const directory = posix.join(request.home, LIVE_DIRECTORY.terminal);
	const own = (name: string) =>
		remoteOwnPath(request.home, name, request.controlSocketPath);
	const skillRoot = own("skill");
	const cliBinDirectory = remoteCliBinDirectory(
		request.home,
		request.controlSocketPath,
	);
	return {
		directory,
		skillRoot,
		skillFile: skillFileIn(skillRoot, "devhub"),
		socket: `${own("control")}.sock`,
		cliBinDirectory,
		cli: posix.join(cliBinDirectory, REMOTE_CLI_NAME),
	};
}

/**
 * The directory the `devhub` shim goes in on a machine DevHub is not running on.
 *
 * A *directory* per DevHub and not a shared `bin`, because the whole directory
 * is what goes on a pane's PATH: two DevHub profiles reaching one host would
 * otherwise put two `devhub` scripts at one path, and the second to start would
 * take the first's name. Tagged by the control socket, like everything else
 * under this directory, for exactly that reason (`remoteProfileTag`).
 *
 * Derived from two facts a machine can be asked for long before the shim
 * exists, so the PATH entry can be stated when a session is created rather than
 * waiting on a file being written.
 */
export function remoteCliBinDirectory(
	home: string,
	controlSocketPath: string,
): string {
	return remoteOwnPath(home, REMOTE_CLI_DIRECTORY_PREFIX, controlSocketPath);
}

/** The pane tools' directory on such a machine (`terminal/paneTools.ts`). */
export function remotePaneToolsDirectory(
	home: string,
	controlSocketPath: string,
): string {
	return remoteOwnPath(home, "nvim", controlSocketPath);
}

/** This DevHub's own `<name>-<tag>` there: every DevHub's that reaches it are side by side. */
function remoteOwnPath(
	home: string,
	name: string,
	controlSocketPath: string,
): string {
	return posix.join(
		home,
		LIVE_DIRECTORY.terminal,
		`${name}-${remoteProfileTag(controlSocketPath)}`,
	);
}
