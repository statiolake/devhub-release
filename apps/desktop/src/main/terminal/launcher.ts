/**
 * Where DevHub's own files go on a machine it is not running on, and the
 * `devhub` command's shim there (`SshRuntime.terminalLauncher`).
 */

import type { MachineSkill } from "../runtime/runtime.js";
import { LIVE_DIRECTORY } from "../runtime/machineHome.js";
import { skillFileIn } from "../../model/skillFile.js";
import { type DevhubReached, devhubLine } from "../cli/devhubLine.js";
import { remoteProfileTag } from "../runtime/profileTag.js";
import { posix } from "node:path";
import { shellQuote, GENERATED } from "../../model/shellQuote.js";

export const REMOTE_CLI_NAME = "devhub";

export const REMOTE_CLI_DIRECTORY_PREFIX = "bin";

/**
 * The `devhub` a pane on another machine runs: the app's own binary installed
 * there, over DevHub's forwarded control socket.
 *
 * Generated because it records what the binary cannot discover on its own:
 * which install of it is this DevHub's, and the socket DevHub is answering on
 * over there. Written rather than exported through the environment, because
 * `DEVHUB_*` is a family a terminal is not supposed to inherit.
 *
 * `DEVHUB_MACHINE` is which computer the paths typed into this pane are paths
 * on: without it DevHub would match a host's `/srv/app` against a Workspace of
 * the same name here. There is no `DEVHUB_LAUNCH_COMMAND`, and its absence is
 * the truth rather than an omission: DevHub runs on the machine the window is
 * on, and nothing over here can start it.
 */
export function remoteCliScript(
	/** The installed `devhub` binary on that machine. */
	execPath: string,
	reached: Required<Pick<DevhubReached, "controlSocket" | "machine">>,
): string {
	return [
		"#!/bin/sh",
		`${GENERATED} Written at every start: do not copy.`,
		"#",
		"# The paths below name one running DevHub, on the machine its window is",
		"# on, reached over a socket forwarded onto this one. They are rewritten",
		"# every time that DevHub starts.",
		`if [ ! -x ${shellQuote(execPath)} ]; then`,
		`\techo ${shellQuote(`devhub: ${execPath} is not there to run, so there is nothing here that can reach DevHub.`)} >&2`,
		"\texit 1",
		"fi",
		devhubLine(reached, execPath, '"$@"'),
		"",
	].join("\n");
}

export interface RemoteTerminalPaths {
	/** `~/.devhub/terminal`, which holds the rest. */
	readonly directory: string;
	/** Where DevHub's control socket is forwarded to. */
	readonly socket: string;
	/** The one added to the pane's PATH, for the `devhub` shim. */
	readonly cliBinDirectory: string;
	/**
	 * Its `cli` is the shim, by its full path, so its root is tagged like the
	 * shim's directory.
	 */
	readonly skill: MachineSkill;
}

export function remoteTerminalPaths(request: {
	readonly home: string;
	readonly controlSocketPath: string;
}): RemoteTerminalPaths {
	const directory = posix.join(request.home, LIVE_DIRECTORY.terminal);
	const own = (name: string) =>
		remoteOwnPath(request.home, name, request.controlSocketPath);
	const root = own("skill");
	const cliBinDirectory = remoteCliBinDirectory(
		request.home,
		request.controlSocketPath,
	);
	return {
		directory,
		skill: {
			root,
			skillFile: skillFileIn(root, "devhub"),
			cli: posix.join(cliBinDirectory, REMOTE_CLI_NAME),
		},
		socket: `${own("control")}.sock`,
		cliBinDirectory,
	};
}

/**
 * A *directory* per DevHub and not a shared `bin` (`docs/remote-ssh.md` says
 * why).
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

/** `terminal/paneTools.ts`'s, on such a machine. */
export function remotePaneToolsDirectory(
	home: string,
	controlSocketPath: string,
): string {
	return remoteOwnPath(home, "nvim", controlSocketPath);
}

/** This DevHub's own `<name>-<tag>` there. */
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
