/**
 * DevHub as the clipboard of the programs in its panes, end to end: the
 * scripts `TmuxTerminalRuntime` writes beside a pane's `nvim`
 * (`terminalClipboardShims.ts`), the real `devhub clipboard` they run
 * (`cli/clipboard.go`, the app build's), the real control socket
 * (`startControlServer`) — reached as a host's pane reaches it, through the
 * `devhub` shim a host gets (`remoteCliScript`) — and a real Neovim, with
 * DevHub's provider set before a config like the person's, with DevHub's GUI
 * attached and after it has gone.
 *
 * DevHub's own Neovim (`testNeovim.ts`) and `devhub` (`testDevhub.ts`).
 */

import { spawn, type ChildProcess } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { makeSocketDir } from "../../model/testScratch.js";
import {
	startControlServer,
	type ControlHandlers,
	type ControlServer,
} from "../cli/controlServer.js";
import { TEST_DEVHUB } from "../cli/testDevhub.js";
import { remoteCliScript } from "../terminal/launcher.js";
import { NeovimClient } from "./neovimRpc.js";
import { NeovimUi, type NeovimUiSink } from "./neovimUi.js";
import {
	CLIPBOARD_NEOVIM_CMD,
	CLIPBOARD_TOOLS,
	clipboardShimScript,
	type ClipboardShimTarget,
} from "./terminalClipboardShims.js";
import { TEST_NVIM } from "./testNeovim.js";

const NVIM = TEST_NVIM;
const DEVHUB = TEST_DEVHUB;
const BASE_PATH = "/usr/bin:/bin";

/** The Mac: its clipboard, what was asked of it, and whether hosts may read it. */
const mac = {
	text: "",
	asked: [] as string[],
	remoteRead: true,
};

const handlers: ControlHandlers = {
	personStarted: () => undefined,
	activate: () => Promise.resolve(""),
	open: () => Promise.resolve(""),
	waitEnded: () => Promise.resolve(""),
	addAgent: () => Promise.resolve(""),
	version: () => Promise.resolve(""),
	metrics: () => Promise.resolve(""),
	tell: () => Promise.resolve({ message: "", data: {} }),
	clipboardWrite: (text, machine) => {
		mac.asked.push(`copy ${machine ?? "here"}`);
		mac.text = text;
		return Promise.resolve();
	},
	clipboardRead: (machine) => {
		mac.asked.push(`paste ${machine ?? "here"}`);
		if (machine !== undefined && machine !== "local" && !mac.remoteRead)
			return Promise.reject(new Error("reading from hosts is off"));
		return Promise.resolve(mac.text);
	},
};

let scratch = "";
let server: ControlServer | undefined;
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
	server = await startControlServer(socket, handlers);
	// The host's `devhub`, as `RemoteShellRuntime.terminalLauncher` writes it.
	const hostDevhub = join(scratch, "bin", "devhub");
	mkdirSync(join(scratch, "bin"));
	writeFileSync(
		hostDevhub,
		remoteCliScript({
			execPath: DEVHUB,
			socketPath: socket,
			machine: "ssh:box",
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
describe.skipIf(DEVHUB === undefined)(
	"a pane's clipboard tools",
	{ timeout: 20_000 },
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
			expect(mac.asked).toContain("copy ssh:box");
			expect(mac.asked.every((asked) => asked.endsWith("ssh:box"))).toBe(true);
		});

		it("moves 16 MiB, and refuses more without sending it", async () => {
			const big = "0123456789abcdef".repeat(1024 * 1024);
			expect((await run(hostTools, "pbcopy", big)).code).toBe(0);
			expect(mac.text.length).toBe(big.length);
			expect((await run(hostTools, "pbpaste")).stdout.length).toBe(big.length);
			mac.asked = [];
			const over = await run(hostTools, "pbcopy", `${big}x`);
			expect(over.code).toBe(1);
			expect(over.stderr).toContain("over 16 MiB");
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
			expect(mac.asked).toEqual(["copy local"]);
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

/**
 * The person's config, as theirs is (`config/clipboard.lua` in their
 * dotfiles): keep a `g:clipboard` already set, else their own provider when
 * `$CCLI_PORT` says one is there. What it saw is `g:config_saw`.
 */
const PERSONS_CONFIG = `
vim.g.config_saw = type(vim.g.clipboard) == "table" and vim.g.clipboard.name or "nothing"
if vim.g.clipboard then return end
if vim.env.CCLI_PORT then
  vim.g.clipboard = { name = "ccli", copy = { ["+"] = { "false" }, ["*"] = { "false" } }, paste = { ["+"] = { "false" }, ["*"] = { "false" } } }
end
`;

async function startNeovim(
	argv: readonly string[],
): Promise<{ readonly nvim: NeovimClient; readonly socket: string }> {
	const directory = makeSocketDir("clipnvim");
	const socket = join(directory, "s");
	const init = join(directory, "init.lua");
	writeFileSync(init, PERSONS_CONFIG);
	const child = spawn(
		NVIM as string,
		[...argv, "--listen", socket, "-u", init, "-i", "NONE", "-n"],
		{
			stdio: ["pipe", "ignore", "ignore"],
			env: {
				...process.env,
				PATH: `${hostTools}:${BASE_PATH}`,
				DEVHUB_NVIM_SHIM: hostTools,
				CCLI_PORT: "1234",
			},
		},
	);
	children.push(child);
	child.on("exit", () => {
		rmSync(directory, { recursive: true, force: true });
	});
	for (let i = 0; i < 400 && !existsSync(socket); i += 1)
		await new Promise((resolve) => setTimeout(resolve, 25));
	return { nvim: await NeovimClient.connect(socket), socket };
}

const YANK = (text: string) =>
	`vim.api.nvim_buf_set_lines(0, 0, -1, false, { ${JSON.stringify(text)} }); vim.cmd('normal! "+yy')`;
const PUT = `vim.api.nvim_buf_set_lines(0, 0, -1, false, {}); vim.cmd('normal! "+P'); return vim.api.nvim_buf_get_lines(0, 0, -1, false)`;

async function until(check: () => boolean, what: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

describe.skipIf(NVIM === undefined || DEVHUB === undefined)(
	"a Neovim's clipboard in a DevHub pane",
	() => {
		it("is DevHub's before the person's config, and reaches the Mac with no GUI", async () => {
			// The managed Neovim's way, and the TUI the pane's nvim falls back
			// to: `--cmd`, no UI.
			const { nvim } = await startNeovim([
				"--cmd",
				CLIPBOARD_NEOVIM_CMD,
				"--headless",
			]);
			expect(
				await nvim.request("nvim_exec_lua", [
					"return { vim.g.config_saw, vim.g.clipboard.name }",
					[],
				]),
			).toEqual(["devhub", "devhub"]);
			await nvim.request("nvim_exec_lua", [YANK("no GUI"), []]);
			expect(mac.text).toBe("no GUI\n");
			mac.text = "from the Mac\n";
			expect(await nvim.request("nvim_exec_lua", [PUT, []])).toEqual([
				"from the Mac",
				"",
			]);
			expect(mac.asked).toEqual(["copy ssh:box", "paste ssh:box"]);
			nvim.close();
		});

		it("goes over the GUI's channel while attached, a big copy and a GUI gone through the pane's tools", async () => {
			// A pane's nvim: `--embed`, DevHub's setup before the config.
			const { nvim, socket } = await startNeovim([
				"--cmd",
				CLIPBOARD_NEOVIM_CMD,
				"--embed",
			]);
			const gui = { text: "on the GUI's channel" };
			const ui = new NeovimUi(nvim, {
				read: () => Promise.resolve(gui.text),
				write: (text) => {
					gui.text = text;
				},
			});
			const sink: NeovimUiSink = {
				redraw: () => undefined,
				guiWindows: () => undefined,
				guiOpen: () => undefined,
				guiClose: () => undefined,
				guiSend: () => undefined,
			};
			await ui.attach(sink, 80, 24);
			expect(
				await ui.request("nvim_exec_lua", ["return vim.g.config_saw", []]),
			).toBe("devhub");
			await ui.request("nvim_exec_lua", [YANK("attached"), []]);
			await until(
				() => gui.text === "attached\n",
				"the yank on the GUI's clipboard",
			);
			expect(await ui.request("nvim_exec_lua", [PUT, []])).toEqual([
				"attached",
				"",
			]);
			expect(mac.asked).toEqual([]);
			// Over a MiB: on a connection of its own, the redraws not behind it.
			const big = "y".repeat(2 * 1024 * 1024);
			await ui.request("nvim_exec_lua", [YANK(big), []]);
			await until(
				() => mac.text.length === big.length + 1,
				"the big yank on the Mac",
			);
			expect(gui.text).toBe("attached\n");
			// The GUI goes (DevHub quit): the pane's tools from here on.
			nvim.close();
			mac.asked = [];
			const after = await NeovimClient.connect(socket);
			await after.request("nvim_exec_lua", [YANK("GUI gone"), []]);
			expect(mac.text).toBe("GUI gone\n");
			expect(await after.request("nvim_exec_lua", [PUT, []])).toEqual([
				"GUI gone",
				"",
			]);
			expect(mac.asked).toEqual(["copy ssh:box", "paste ssh:box"]);
			after.close();
		});
	},
);
