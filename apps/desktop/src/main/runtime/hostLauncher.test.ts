/** The `devhub` launcher an ssh host is given, and the control socket it needs. */

import type { ToolDelivery } from "./toolDelivery.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SshRuntime } from "./ssh.js";
import { spawn } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
	fakeRuntime,
	control,
	FAKE_ENVIRONMENT,
	withFakeSsh,
} from "./sshRuntime.testKit.js";
import type { TerminalLauncherSpec } from "./runtime.js";
import { Buffer } from "node:buffer";

withFakeSsh();

/**
 * The app's own `devhub`, as a launcher test delivers it: one file, the
 * binary format `BundledToolDelivery` hands over. A script standing in for
 * the Go binary, answering `--help` as the binary does.
 */
const FAKE_DEVHUB_BYTES = new TextEncoder().encode(
	'#!/bin/sh\nif [ "$1" = --help ]; then echo "devhub — drive the running DevHub"; exit 0; fi\n[ "$1" = --version ] && [ ! -f "$HOME/no-devhub-answer" ]\n',
);

const FAKE_DEVHUB: ToolDelivery = {
	tool: "devhub",
	version: "0123456789ab",
	directory: ".devhub-server/devhub",
	tarball: () =>
		Promise.resolve({
			bytes: FAKE_DEVHUB_BYTES,
			format: "binary",
			topLevelDirectory: "",
			verifiedSha256: "0".repeat(64),
		}),
};

function DEVHUB_ON_HOST(home: string): string {
	return `${home}/.devhub-server/devhub/0123456789ab/bin/devhub`;
}

/**
 * The launcher a workbench *on the host* runs, installed over the same ssh.
 *
 * The fake ssh runs the commands here, so the "host" is a scratch `$HOME` and
 * the files DevHub writes are files this test can read. What that leaves
 * unexercised is OpenSSH's own `-O forward`, which is why the argv is asserted
 * from the fake's log rather than inferred from the socket appearing: the
 * composition is DevHub's, and the binding is OpenSSH's.
 */
describe("the terminal launcher on the host", () => {
	let remoteHome: string;
	let log: string;
	let runtimes: SshRuntime[];

	beforeEach(async () => {
		runtimes = [];
		remoteHome = await mkdtemp("/tmp/devhub-remote-home-");
		log = join(remoteHome, "ssh.log");
	});
	afterEach(async () => {
		for (const runtime of runtimes) await runtime.dispose();
		await rm(remoteHome, { recursive: true, force: true });
	});

	function runtimeWith(
		forward: "bind" | "refuse" | "silent" = "bind",
	): SshRuntime {
		const runtime = fakeRuntime({
			localEnvironment: {
				...FAKE_ENVIRONMENT,
				HOME: remoteHome,
				DEVHUB_FAKE_SSH_LOG: log,
				DEVHUB_FAKE_FORWARD: forward,
			},
			devhub: FAKE_DEVHUB,
		});
		runtimes.push(runtime);
		return runtime;
	}

	const spec: TerminalLauncherSpec = {
		controlSocketPath: "/data/devhub/devhub/control.sock",
		roadSocket: () => Promise.resolve("/data/devhub/hosts/box.sock"),
		holder: { owner: "a".repeat(32), machine: "laptop" },
	};

	async function shimOf(launcher: { binDirectory: string | undefined }) {
		return readFile(`${launcher.binDirectory ?? ""}/devhub`, "utf8");
	}

	it("installs the app's own devhub there, and no Node, asking program or launcher", async () => {
		const launcher = await runtimeWith().terminalLauncher(spec);
		expect(launcher.unreachable).toBeUndefined();
		const binary = DEVHUB_ON_HOST(remoteHome);
		expect(await readFile(binary)).toEqual(Buffer.from(FAKE_DEVHUB_BYTES));
		expect((await stat(binary)).mode & 0o777).toBe(0o755);
		const terminal = join(remoteHome, ".devhub", "terminal");
		expect((await readdir(terminal)).sort()).toEqual(
			expect.arrayContaining([expect.stringMatching(/^bin-[0-9a-f]{12}$/)]),
		);
		for (const name of await readdir(terminal)) {
			expect(name).not.toMatch(/^(js|devhub-terminal-)/);
		}
		await expect(
			stat(join(remoteHome, ".devhub-server", "node")),
		).rejects.toThrow();
	});

	it("installs it once: a second DevHub with the same build finds it answering", async () => {
		await runtimeWith().terminalLauncher(spec);
		const before = (await stat(DEVHUB_ON_HOST(remoteHome))).mtimeMs;
		await runtimeWith().terminalLauncher(spec);
		expect((await stat(DEVHUB_ON_HOST(remoteHome))).mtimeMs).toBe(before);
	});

	it("takes away an older build's command only when it is long unasked for and nothing there uses it", async () => {
		const commands = join(remoteHome, ".devhub-server", "devhub");
		const terminal = join(remoteHome, ".devhub", "terminal");
		const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
		const program = async (version: string, at: Date) => {
			const path = join(commands, version, "bin", "devhub");
			await mkdir(join(commands, version, "bin"), { recursive: true });
			await writeFile(path, "sleep 60 & wait\n");
			await utimes(join(commands, version), at, at);
			return path;
		};
		// Nothing DevHub put there.
		await mkdir(join(commands, "aaaa-notes"), { recursive: true });
		await utimes(join(commands, "aaaa-notes"), longAgo, longAgo);
		// Last by name: once it is gone, each of the others has been judged.
		await program("eeeeeeeeeeee", longAgo);
		await program("bbbbbbbbbbbb", new Date());
		// Another DevHub's launcher, which its panes have on their PATH.
		await mkdir(join(terminal, "bin-another"), { recursive: true });
		await writeFile(
			join(terminal, "bin-another", "devhub"),
			`exec '${await program("cccccccccccc", longAgo)}' "$@"\n`,
		);
		const running = spawn("/bin/sh", [await program("dddddddddddd", longAgo)], {
			detached: true,
			stdio: "ignore",
		});
		try {
			await runtimeWith().terminalLauncher(spec);
			await vi.waitFor(async () => {
				expect((await readdir(commands)).sort()).toEqual([
					"0123456789ab",
					"aaaa-notes",
					"bbbbbbbbbbbb",
					"cccccccccccc",
					"dddddddddddd",
				]);
			}, 10_000);
		} finally {
			process.kill(-(running.pid ?? Number.NaN), "SIGKILL");
		}
	});

	it("marks the command it is given as asked for, so no other DevHub takes it for left over", async () => {
		await runtimeWith().terminalLauncher(spec);
		const directory = join(DEVHUB_ON_HOST(remoteHome), "..", "..");
		const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
		await utimes(directory, longAgo, longAgo);
		await runtimeWith().terminalLauncher(spec);
		expect((await stat(directory)).mtimeMs).toBeGreaterThan(
			Date.now() - 60_000,
		);
	});

	it("forwards DevHub's own control socket onto the host", async () => {
		const launcher = await runtimeWith().terminalLauncher(spec);
		const remoteSocket =
			/DEVHUB_CONTROL_SOCKET='([^']*)'/.exec(await shimOf(launcher))?.[1] ?? "";
		expect(remoteSocket).toMatch(
			new RegExp(
				`^${remoteHome}/\\.devhub/terminal/control-[0-9a-f]{12}\\.sock$`,
			),
		);
		const lines = (await readFile(log, "utf8")).split("\n");
		const forward = lines.find((line) => line.includes("-O forward"));
		expect(forward).toContain(`-R ${remoteSocket}:/data/devhub/hosts/box.sock`);
		expect(forward).toContain("build-box.example.com");
	});

	it("puts a devhub on the host that says which machine it is on", async () => {
		const launcher = await runtimeWith().terminalLauncher(spec);
		expect(launcher.binDirectory).toMatch(
			new RegExp(`^${remoteHome}/\\.devhub/terminal/bin-[0-9a-f]{12}$`),
		);
		const shim = `${launcher.binDirectory ?? ""}/devhub`;
		const script = await readFile(shim, "utf8");
		expect(script).toContain("DEVHUB_MACHINE='ssh:build-box.example.com'");
		expect(script).toContain(`exec '${DEVHUB_ON_HOST(remoteHome)}' "$@"`);
		expect(script).toMatch(
			/DEVHUB_CONTROL_SOCKET='[^']*\/control-[0-9a-f]{12}\.sock'/,
		);
		expect((await stat(shim)).mode & 0o777).toBe(0o755);
	});

	it("writes the /devhub skill on the host, naming the host's devhub", async () => {
		const launcher = await runtimeWith().terminalLauncher({
			...spec,
			skillTexts: (cli) => ({
				devhub: `run ${cli}\n`,
				"devhub-member": `member ${cli}\n`,
			}),
		});
		const skill = launcher.skill;
		expect(skill).toBeDefined();
		expect(skill?.cli).toBe(`${launcher.binDirectory ?? ""}/devhub`);
		expect(skill?.root).toMatch(
			new RegExp(`^${remoteHome}/\\.devhub/terminal/skill-[0-9a-f]{12}$`),
		);
		expect(skill?.skillFile).toBe(
			`${skill?.root ?? ""}/.claude/skills/devhub/SKILL.md`,
		);
		expect(await readFile(skill?.skillFile ?? "", "utf8")).toBe(
			`run ${skill?.cli ?? ""}\n`,
		);
		expect((await stat(skill?.skillFile ?? "")).mode & 0o777).toBe(0o600);
		expect((await stat(skill?.root ?? "")).mode & 0o777).toBe(0o700);
	});

	it("writes no skill when none is asked for", async () => {
		const launcher = await runtimeWith().terminalLauncher(spec);
		expect(launcher.skill).toBeUndefined();
	});

	// A unix socket left by a previous DevHub is a file, and sshd will not bind
	// over one unless the host was configured to — which is the host's business.
	// Removing it from this side needs no such configuration.
	it("clears its own stale socket before asking for the forward", async () => {
		await runtimeWith().terminalLauncher(spec);
		const lines = (await readFile(log, "utf8")).split("\n");
		const removed = lines.findIndex((line) => line.includes("rm -f --"));
		const forwarded = lines.findIndex((line) => line.includes("-O forward"));
		expect(removed).toBeGreaterThanOrEqual(0);
		expect(removed).toBeLessThan(forwarded);
	});

	/**
	 * Defect (F): a restart onto a ControlMaster that is still up.
	 *
	 * A master outlives the DevHub that started it — that is what a master is
	 * for — so the next DevHub finds the previous one's forward of this same
	 * remote path still registered, pointing at a local socket nothing is
	 * behind. OpenSSH answers a second `-O forward` for a path it already
	 * forwards with success and binds nothing, so DevHub correctly reported
	 * "nothing is listening there" and the window then had no launcher at all,
	 * with no way back but killing the master by hand.
	 */
	it("re-establishes its forward on a master that is still holding the last one", async () => {
		const first = await runtimeWith().terminalLauncher(spec);
		expect(first.unreachable).toBeUndefined();

		// A second DevHub, the same paths, the same live master.
		const second = await runtimeWith().terminalLauncher(spec);
		expect(second.unreachable).toBeUndefined();

		const lines = (await readFile(log, "utf8")).split("\n");
		const cancels = lines.filter((line) => line.includes("-O cancel"));
		expect(cancels).toHaveLength(2);
		// The cancel names the same `<remote>:<local>` pair the forward does,
		// because to OpenSSH that pair *is* the forward's name.
		const forward = lines.find((line) => line.includes("-O forward")) ?? "";
		const pair = forward.slice(forward.indexOf("-R ") + 3).split(" ")[0] ?? "";
		expect(pair).not.toBe("");
		expect(cancels[0]).toContain(`-R ${pair}`);
		// And it comes before the forward it is making room for.
		const firstCancel = lines.findIndex((line) => line.includes("-O cancel"));
		expect(firstCancel).toBeLessThan(
			lines.findIndex((line) => line.includes("-O forward")),
		);
	});

	it("says so when ssh refuses the forward, and installs the launcher anyway", async () => {
		const launcher = await runtimeWith("refuse").terminalLauncher(spec);
		expect(launcher.unreachable?.message).toContain("build-box.example.com");
		expect(launcher.unreachable?.message).toContain("cannot bind");
		// What the person can do about it, sshd's own words quoted.
		expect(launcher.unreachable?.shown).toMatch(
			/（ssh: .*cannot bind.*）。.*AllowStreamLocalForwarding/u,
		);
		// Still written: run from the host it says the socket is not answering,
		// which is the same fact where a person is actually looking.
		expect(await shimOf(launcher)).toContain("DEVHUB_CONTROL_SOCKET=");
	});

	// `-O forward` can report success and leave nothing bound. A launcher
	// pointed at a socket that is not there is the silent failure this whole
	// arrangement exists to prevent, so the forward is checked and not trusted.
	it("says so when ssh reports a forward that bound nothing", async () => {
		const launcher = await runtimeWith("silent").terminalLauncher(spec);
		expect(launcher.unreachable?.message).toContain("nothing is listening");
	});

	it("restores the forward when the ControlMaster changes", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const runtime = runtimeWith();
		try {
			const launcher = await runtime.terminalLauncher(spec);
			expect(launcher.unreachable).toBeUndefined();
			const remote =
				/DEVHUB_CONTROL_SOCKET='([^']*)'/.exec(await shimOf(launcher))?.[1] ??
				"";
			await rm(`${remote}.fwd`);
			await writeFile(join(control, "fake-master"), "4243");
			await writeFile(log, "");
			vi.advanceTimersByTime(10_000);
			await vi.waitFor(async () => {
				const lines = await readFile(log, "utf8");
				expect(lines).toContain("-O forward");
				expect(lines).toContain("--version");
				// Asked of ssh, it is bound a moment later.
				expect((await stat(remote)).isSocket()).toBe(true);
			});
		} finally {
			await runtime.dispose();
			vi.useRealTimers();
		}
	});

	it("leaves the socket to another machine's DevHub that answers there, says which, and takes it once that one is gone", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const other = await runtimeWith().terminalLauncher({
			...spec,
			holder: { owner: "b".repeat(32), machine: "desk\u0007top" },
			skillTexts: () => ({ devhub: "the other's\n" }),
		});
		expect(other.unreachable).toBeUndefined();
		// Bound over the other machine's own connection, not over this one's.
		const remote =
			/DEVHUB_CONTROL_SOCKET='([^']*)'/.exec(await shimOf(other))?.[1] ?? "";
		await rm(`${remote}.fwd`);
		const runtime = runtimeWith();
		try {
			await writeFile(log, "");
			const onStatusChange = vi.fn();
			const launcher = await runtime.terminalLauncher({
				...spec,
				onStatusChange,
				skillTexts: () => ({ devhub: "this one's\n" }),
			});
			expect(launcher.unreachable?.shown).toContain("別のマシン（desk top）");
			expect(onStatusChange).toHaveBeenLastCalledWith(expect.anything(), true);
			expect(launcher.skill).toBeUndefined();
			expect(await readFile(other.skill?.skillFile ?? "", "utf8")).toBe(
				"the other's\n",
			);
			expect(await readFile(log, "utf8")).not.toContain("-O forward");
			// It answers no more: its socket's file is all that is left of it.
			await writeFile(join(remoteHome, "no-devhub-answer"), "");
			vi.advanceTimersByTime(10_000);
			await vi.waitFor(async () => {
				expect(await readFile(log, "utf8")).toContain("-O forward");
			});
			await rm(join(remoteHome, "no-devhub-answer"));
			await vi.waitFor(() => {
				vi.advanceTimersByTime(10_000);
				expect(launcher.unreachable).toBeUndefined();
			});
			expect(launcher.skill).toBeDefined();
		} finally {
			await runtime.dispose();
			vi.useRealTimers();
		}
	});

	it("retries a forward whose DevHub probe failed", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const runtime = runtimeWith();
		try {
			await writeFile(join(remoteHome, "no-devhub-answer"), "");
			const onStatusChange = vi.fn();
			const launcher = await runtime.terminalLauncher({
				...spec,
				onStatusChange,
			});
			expect(launcher.unreachable?.message).toContain("DevHub did not answer");
			await rm(join(remoteHome, "no-devhub-answer"));
			await writeFile(log, "");
			vi.advanceTimersByTime(10_000);
			await vi.waitFor(() => {
				expect(launcher.unreachable).toBeUndefined();
				expect(onStatusChange).toHaveBeenLastCalledWith(undefined, false);
			});
		} finally {
			await runtime.dispose();
			vi.useRealTimers();
		}
	});

	it("installs it when it is asked again after a failure", async () => {
		// Where the launcher goes is taken by a file, for a while.
		const taken = join(remoteHome, ".devhub");
		await writeFile(taken, "");
		const runtime = runtimeWith();
		await expect(runtime.terminalLauncher(spec)).rejects.toThrow();
		await rm(taken);
		const launcher = await runtime.terminalLauncher(spec);
		expect(await shimOf(launcher)).toContain(DEVHUB_ON_HOST(remoteHome));
	});
});
