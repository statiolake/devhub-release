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
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isTestSupport } from "../../model/testSupport.testKit.js";

const MAIN = fileURLToPath(new URL("..", import.meta.url));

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

function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.tsx?$/u.test(name) && !isTestSupport(name) ? [path] : [];
	});
}

const RUNTIME_IMPORT =
	/from\s+"(?:\.\.?\/)+(?:terminal\/)?(?:tmux\w*|ptyWindows|olderSessions|ownedSessions|launchScripts|oneShotFiles|machineProcesses|operationGate|serverEnvironment)\.js"/u;

describe("the PTY port's boundary", () => {
	it("is crossed only by the server's own files and the ones not moved yet", () => {
		const reaching = sources(MAIN)
			.filter((path) => RUNTIME_IMPORT.test(readFileSync(path, "utf8")))
			.map((path) => relative(MAIN, path))
			.filter(
				(path) =>
					!path.startsWith("terminal/") && !path.startsWith("pty/tmux/"),
			)
			.sort();
		expect(reaching).toEqual([...NOT_YET_MOVED].sort());
	});

	it("keeps the Agents' sessions behind it", () => {
		const agentFiles = sources(join(MAIN, "agent"))
			.filter((path) => RUNTIME_IMPORT.test(readFileSync(path, "utf8")))
			.map((path) => relative(MAIN, path));
		expect(agentFiles).toEqual([]);
	});
});
