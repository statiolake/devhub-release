/**
 * The line the PTY port draws (`ptyServer.ts`): above it, nothing reaches
 * tmux. The runtime (`terminal/tmux*.ts`) and the files beside it are the
 * server's own, and `pty/tmux/` is the port's tmux side; any other file
 * that imports the runtime is one that has not moved behind the port yet,
 * and is named here. The list only shrinks: a file that moves comes off it
 * (this test fails until it does), and a new file that reaches for tmux
 * fails here instead of quietly becoming a second way to drive a PTY.
 */

import { describe, expect, it } from "vitest";
import { shippedSources } from "../../model/sourceImports.testKit.js";

/**
 * Not behind the port yet: what each still uses the runtime for, and the
 * step of `docs/decisions/layout.md` that takes it off this list (which
 * says the same, file by file).
 */
const NOT_YET_MOVED = [
	// The composition root: it builds each machine's runtime and hands it to
	// the PTY server (`TmuxPtyServer`) and the views, by type only. It stays
	// until Step 4, which builds the PTY server per machine behind the port.
	"shell/terminalWiring.ts",
];

const RUNTIME_IMPORT =
	/from\s+"(?:\.\.?\/)+(?:terminal\/)?(?:tmux\w*|ptyWindows|olderSessions|ownedSessions|launchScripts|oneShotFiles|machineProcesses|operationGate|serverEnvironment)\.js"/u;

/** The sources of main that import the runtime, by their paths from `main/`. */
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
