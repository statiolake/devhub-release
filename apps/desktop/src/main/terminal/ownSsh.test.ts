import { describe, expect, it, vi } from "vitest";
import { runChildHere } from "./childRun.js";
import { spawnThroughHub } from "./hubChild.js";
import { OWN_SSH, type OwnSshNews, OwnSshProcesses } from "./ownSsh.js";
import { openPty } from "./pty.js";
import { runStreamHere } from "./streamRun.js";

const news = (pid: number, host: string, running: boolean): OwnSshNews => ({
	type: "own-ssh",
	pid,
	host,
	running,
});

describe("DevHub's own ssh processes", () => {
	it("are those started and not ended, each for its host", () => {
		const list = new OwnSshProcesses();
		const main = list.teller();
		main.heard(news(10, "build", true));
		main.heard(news(11, "other", true));
		expect(list.now()).toEqual([
			{ pid: 10, host: "build" },
			{ pid: 11, host: "other" },
		]);
		main.heard(news(10, "build", false));
		expect(list.now()).toEqual([{ pid: 11, host: "other" }]);
	});

	it("go with the process that started them, which would say no more when they end", () => {
		const list = new OwnSshProcesses();
		const [helper, main] = [list.teller(), list.teller()];
		helper.heard(news(10, "build", true));
		main.heard(news(11, "build", true));
		helper.gone();
		expect(list.now()).toEqual([{ pid: 11, host: "build" }]);
		// A late word of one's end is not another's.
		helper.heard(news(11, "build", false));
		expect(list.now()).toEqual([{ pid: 11, host: "build" }]);
	});
});

describe("an ssh of DevHub's own", () => {
	const spec = {
		file: "/bin/sh",
		args: ["-c", "sleep 0.3"],
		cwd: "/",
		env: { PATH: process.env["PATH"] },
		ownSsh: "build",
	};
	it.each([
		[
			"a command",
			() =>
				runChildHere({
					...spec,
					stdin: undefined,
					stdoutBytes: 0,
					stderrBytes: 0,
					overflow: "truncate",
					streamOutput: false,
				}),
		],
		["a stream", () => runStreamHere(spec, {})],
		[
			"a host's hub",
			() =>
				spawnThroughHub(
					{ key: "own ssh", launch: spec, script: "true" },
					"none",
				).on("error", () => undefined),
		],
		[
			"a terminal",
			() =>
				openPty({ ...spec, cols: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 }),
		],
	])("is known from its start to its end as %s", async (_what, start) => {
		expect(OWN_SSH.now()).toEqual([]);
		start();
		expect(OWN_SSH.now()).toEqual([
			{ pid: expect.any(Number) as number, host: "build" },
		]);
		await vi.waitFor(() => {
			expect(OWN_SSH.now()).toEqual([]);
		}, 5_000);
	});
});
