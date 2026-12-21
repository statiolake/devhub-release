/**
 * How a Claude GUI Agent's host is told to run the Agent SDK backend
 * (`sdkBridgeMain.ts`) in its CLI's place (`docs/claude-billing.md`).
 *
 * The host starts whatever argv it is given, at launch and at each restart
 * (`hostScript.ts`). For an Agent on API billing that argv is DevHub's own
 * Electron, as Node, running the bridge, with the file main placed the key in
 * for that start (read and deleted by the bridge) and the CLI's whole argv
 * after `--`. So a switch either way is the same restart a rewind or Restart
 * session is: same session, same journal.
 *
 * The bridge runs DevHub's Electron by its path (`process.execPath`) and the
 * SDK runs the Claude Code executable the SDK ships, from its platform
 * package (`@anthropic-ai/claude-agent-sdk-<os>-<arch>`), which packaging
 * puts in the app (`docs/bundled-binaries.md`).
 */

import { join } from "node:path";
import type { AgentSessionCommand } from "../../../terminal/ports.js";
import { CLI_FLAG, FALLBACK_FLAG, KEY_FLAG } from "./sdkOptions.js";

/** What it takes to start the SDK backend on this Mac. */
export interface SdkLaunch {
	/** DevHub's Electron (`process.execPath` of main). */
	readonly electron: string;
	/** `out/main/agent/conversation/claude/sdkBridgeMain.js`. */
	readonly script: string;
	/**
	 * The file main placed the API key in for this start (`placeSecret`),
	 * which the bridge reads and deletes; never the key.
	 */
	readonly keyFile: string;
	/**
	 * The file the bridge writes (empty) when it cannot read the key and runs
	 * the CLI in its place, so main learns the Agent is on the subscription
	 * (`claudeBilling.ts` `keyRefused`); absent: none is written.
	 */
	readonly fallback?: string;
}

/** The bridge in the build, under `APP_ROOT`. */
export function sdkBridgeScript(appRoot: string): string {
	return join(
		appRoot,
		"out",
		"main",
		"agent",
		"conversation",
		"claude",
		"sdkBridgeMain.js",
	);
}

/** `$0` of the shell that makes DevHub's Electron a Node for the bridge. */
const SDK_NAME = "devhub-agent-sdk";

/**
 * The Electron as Node, by path: `$1` Electron, `$2` the bridge, `$3 $4`
 * the key's file (`file <path>`), the rest the CLI's arguments. The variable is set for
 * this one process by the POSIX bootstrap, because the host's restarts
 * change only an argv, never the session's environment.
 */
export const SDK_SCRIPT = `e=$1 s=$2 k=$3 w=$4 c=$5 f=$6
shift 6
ELECTRON_RUN_AS_NODE=1
export ELECTRON_RUN_AS_NODE
exec "$e" "$s" ${KEY_FLAG} "$k" "$w" ${CLI_FLAG} "$c" ${FALLBACK_FLAG} "$f" -- "$@"
`;

/**
 * `cli` (the structured Claude CLI, `guiAgentCli`) as the SDK backend: the
 * CLI's arguments, not its program, which the SDK picks.
 */
export function sdkBackendCommand(
	cli: AgentSessionCommand,
	launch: SdkLaunch,
): AgentSessionCommand {
	return {
		...cli,
		file: "/bin/sh",
		args: [
			"-c",
			SDK_SCRIPT,
			SDK_NAME,
			launch.electron,
			launch.script,
			"file",
			launch.keyFile,
			// The CLI itself, for the bridge to run in its place when the
			// key cannot be read: the Agent never dies of billing.
			cli.file,
			launch.fallback ?? "",
			...cli.args,
		],
	};
}
