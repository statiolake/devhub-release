/**
 * The line the PTY port draws (`ptyServer.ts`): above it, nothing reaches tmux.
 * The runtime (`terminal/tmux*.ts`, and the files beside it) is the server's
 * own, and `pty/tmux/` is the port's tmux side. The list of the files not
 * behind it only shrinks: one that moves comes off it (this test fails until it
 * does), and a new one that reaches for tmux fails here instead of quietly
 * becoming a second way to drive a PTY.
 */

import { describe, expect, it } from "vitest";
import { shippedSources } from "../../model/sourceImports.testKit.js";

/**
 * What each still uses the runtime for, and what takes it off this list.
 */
const NOT_YET_MOVED = [
	// The composition root: it builds each machine's runtime and hands it to
	// the PTY server (`TmuxPtyServer`) and the views, by type only. It stays
	// until the PTY server of each machine is built behind the port.
	"shell/terminalWiring.ts",
];

const RUNTIME_IMPORT =
	/from\s+"(?:\.\.?\/)+(?:terminal\/)?(?:tmux\w*|ptyWindows|olderSessions|ownedSessions|launchScripts|oneShotFiles|machineProcesses|operationGate|serverEnvironment)\.js"/u;

const REACHING = shippedSources()
	.filter(
		({ path, text }) => path.startsWith("main/") && RUNTIME_IMPORT.test(text),
	)
	.map(({ path }) => path.slice("main/".length))
	.sort();

describe("the PTY port's boundary", () => {
	it("is crossed only by the server's own files and the ones not moved yet", () => {
		expect(
			REACHING.filter(
				(path) =>
					!path.startsWith("terminal/") && !path.startsWith("pty/tmux/"),
			),
		).toEqual([...NOT_YET_MOVED].sort());
	});

	it("keeps the Agents' sessions behind it", () => {
		expect(REACHING.filter((path) => path.startsWith("agent/"))).toEqual([]);
	});
});
