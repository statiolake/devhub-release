/**
 * DevHub as the clipboard of the programs in its panes, end to end: the
 * scripts `TmuxTerminalRuntime` writes among a pane's tools
 * (`clipboardShims.ts`), the real `devhub clipboard` they run
 * (`cli/clipboard.go`, the app build's, `devhub.testKit.ts`), and the real
 * control socket (`startControlServer`) — reached as a host's pane reaches
 * it, through the `devhub` shim a host gets (`remoteCliScript`).
 */

import { MAX_CLIPBOARD_SAID } from "../cli/protocol.js";
import { needs } from "../../model/needs.testKit.js";
import { spawn, type ChildProcess } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Refusal } from "../../model/refusal.js";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import {
	startControlServer,
	type ControlHandlers,
	type ControlServer,
} from "../cli/controlServer.js";
import { startedWith } from "../cli/devhubStart.testKit.js";
import { lacksDevhub, TEST_DEVHUB } from "../cli/devhub.testKit.js";
import { remoteCliScript } from "./launcher.js";
import {
	CLIPBOARD_TOOLS,
	clipboardShimScript,
	type ClipboardShimTarget,
} from "./clipboardShims.js";
import {
	isThisMachine,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";

const DEVHUB = TEST_DEVHUB;
const BASE_PATH = "/usr/bin:/bin";

/** The Mac: its clipboard, what was asked of it, and whether hosts may read it. */
const mac = {
	text: "",
	asked: [] as string[],
	remoteRead: true,
};

const handlers: ControlHandlers = {
	activate: () => Promise.resolve({ message: "" }),
	open: () => Promise.resolve({ message: "" }),
	waitEnded: () => Promise.resolve(""),
	addAgent: () => Promise.resolve(""),
	version: () => Promise.resolve(""),
	toolchain: () => Promise.resolve(0),
	metrics: () => Promise.resolve(""),
	tell: () => Promise.resolve({ message: "", data: {} }),
	taskOf: () => Promise.resolve(undefined),
	clipboardWrite: (text) => {
		mac.asked.push("copy");
		mac.text = text;
		return Promise.resolve();
	},
	clipboardRead: (machine) => {
		mac.asked.push(`paste ${machine}`);
		if (!isThisMachine(machine) && !mac.remoteRead)
			return Promise.reject(new Refusal("reading from hosts is off"));
		return Promise.resolve(mac.text);
	},
};

let scratch = "";
let server: ControlServer | undefined;
/** The socket the host's requests come to. */
let hostServer: ControlServer | undefined;
/** A host's pane's tools (`remote`), and this Mac's (`local`). */
let hostTools = "";
let localTools = "";

function writeTools(directory: string, target: ClipboardShimTarget): void {
	mkdirSync(directory, { recursive: true });
	for (const tool of CLIPBOARD_TOOLS) {
		writeFileSync(
			join(directory, tool),
			clipboardShimScript(tool, directory, target),
		);
		chmodSync(join(directory, tool), 0o755);
	}
}

beforeAll(async () => {
	if (DEVHUB === undefined) return;
	scratch = makeSocketDir("clip");
	const socket = join(scratch, "c.sock");
	server = await startControlServer(
		socket,
		startedWith(handlers),
		THIS_MACHINE,
	);
	const hostSocket = join(scratch, "h.sock");
	hostServer = await startControlServer(
		hostSocket,
		startedWith(handlers),
		machineOfHost("box"),
	);
	// The host's `devhub`, as `SshRuntime.terminalLauncher` writes it.
	const hostDevhub = join(scratch, "bin", "devhub");
	mkdirSync(join(scratch, "bin"));
	writeFileSync(
		hostDevhub,
		remoteCliScript(DEVHUB, {
			controlSocket: hostSocket,
			machine: machineOfHost("box"),
		}),
	);
	chmodSync(hostDevhub, 0o755);
	hostTools = join(scratch, "host");
	writeTools(hostTools, { kind: "remote", devhub: hostDevhub });
	localTools = join(scratch, "local");
	writeTools(localTools, {
		kind: "local",
		devhub: DEVHUB,
		controlSocket: socket,
	});
});

afterAll(async () => {
	await server?.close();
	await hostServer?.close();
	if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
});

afterEach(() => {
	mac.text = "";
	mac.asked = [];
	mac.remoteRead = true;
});

/**
 * `command` with the pane's PATH (the tools first) and `input` on stdin.
 * Not `spawnSync`: the control socket answering it is in this process.
 */
function run(
	directory: string,
	command: string,
	input = "",
	path = `${directory}:${BASE_PATH}`,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn("/bin/sh", ["-c", command], {
			env: { PATH: path, HOME: scratch },
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		child.on("error", reject);
		child.on("close", (code) => {
			resolve({
				code,
				stdout: Buffer.concat(out).toString("utf8"),
				stderr: Buffer.concat(err).toString("utf8"),
			});
		});
		child.stdin.on("error", () => undefined);
		child.stdin.end(input);
	});
}

// Each test runs real tools one after another — a shell shim, DevHub's CLI and
// a round trip over the control socket, a few hundred ms apiece — so it is
// given a real-process budget, not the unit tests' 5 s.
describe(
	"a pane's clipboard tools",
	{ timeout: 20_000, ...needs(lacksDevhub) },
	() => {
		it("copy and paste the Mac's clipboard from a host, as each tool is run", async () => {
			expect(
				(await run(hostTools, "xclip -quiet -i -selection clipboard", "one\n"))
					.code,
			).toBe(0);
			expect(mac.text).toBe("one\n");
			expect(
				(await run(hostTools, "xclip -o -selection clipboard")).stdout,
			).toBe("one\n");
			expect((await run(hostTools, "xsel --nodetach -i -b", "two")).code).toBe(
				0,
			);
			expect((await run(hostTools, "xsel -o -b")).stdout).toBe("two");
			expect(
				(
					await run(
						hostTools,
						"wl-copy --foreground --type text/plain",
						"three",
					)
				).code,
			).toBe(0);
			expect((await run(hostTools, "wl-paste --no-newline")).stdout).toBe(
				"three",
			);
			expect((await run(hostTools, "wl-paste")).stdout).toBe("three\n");
			expect(
				(await run(hostTools, "printf 'four' | pbcopy && pbpaste")).stdout,
			).toBe("four");
			expect(new Set(mac.asked)).toEqual(new Set(["copy", "paste ssh:box"]));
		});

		it("moves 16 MiB, and refuses more without sending it", async () => {
			const big = "0123456789abcdef".repeat(1024 * 1024);
			expect((await run(hostTools, "pbcopy", big)).code).toBe(0);
			expect(mac.text.length).toBe(big.length);
			expect((await run(hostTools, "pbpaste")).stdout.length).toBe(big.length);
			mac.asked = [];
			const over = await run(hostTools, "pbcopy", `${big}x`);
			expect(over.code).toBe(1);
			expect(over.stderr).toContain(`${MAX_CLIPBOARD_SAID} を超えている`);
			expect(mac.asked).toEqual([]);
		});

		it("says a refused read from a host, and still copies", async () => {
			mac.remoteRead = false;
			const refused = await run(hostTools, "xclip -o");
			expect(refused.code).toBe(1);
			expect(refused.stderr).toBe(
				"devhub: clipboard: reading from hosts is off\n",
			);
			expect((await run(hostTools, "pbcopy", "still")).code).toBe(0);
			expect(mac.text).toBe("still");
		});

		it("on this Mac, run its own tool when it has one, and DevHub's for one it lacks", async () => {
			// macOS's pbcopy, further down the PATH.
			const own = join(scratch, "own");
			mkdirSync(own, { recursive: true });
			writeFileSync(
				join(own, "pbcopy"),
				`#!/bin/sh\ncat > ${join(own, "copied")}\n`,
			);
			chmodSync(join(own, "pbcopy"), 0o755);
			const path = `${localTools}:${own}:${BASE_PATH}`;
			expect((await run(localTools, "pbcopy", "mine", path)).code).toBe(0);
			expect(readFileSync(join(own, "copied"), "utf8")).toBe("mine");
			expect(mac.asked).toEqual([]);
			// No wl-copy on this Mac (and an xclip with no display is none): DevHub's.
			expect((await run(localTools, "wl-copy", "x11", path)).code).toBe(0);
			expect(mac.text).toBe("x11");
			expect(mac.asked).toEqual(["copy"]);
			const x11 = join(scratch, "x11");
			mkdirSync(x11, { recursive: true });
			writeFileSync(join(x11, "xclip"), "#!/bin/sh\nexit 1\n");
			chmodSync(join(x11, "xclip"), 0o755);
			expect(
				(
					await run(
						localTools,
						"xclip -o",
						"",
						`${localTools}:${x11}:${BASE_PATH}`,
					)
				).stdout,
			).toBe("x11");
			// Another profile's tools further down are not this Mac's own: no loop.
			const other = join(scratch, "other");
			writeTools(other, {
				kind: "local",
				devhub: DEVHUB as string,
				controlSocket: join(scratch, "c.sock"),
			});
			expect(
				(
					await run(
						localTools,
						"wl-paste -n",
						"",
						`${localTools}:${other}:${BASE_PATH}`,
					)
				).stdout,
			).toBe("x11");
		});
	},
);

const children: ChildProcess[] = [];
afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
});
