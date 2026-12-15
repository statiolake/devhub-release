/**
 * DevHub's own ssh — the binary in `out/openssh`, not a fake — against a real
 * sshd on this machine (`docs/remote-ssh.md`, "DevHub's own ssh").
 *
 * The sshd is the operating system's (`/usr/sbin/sshd`: openssh-server, which
 * `scripts/test-local.sh` provisions on Linux; the system's on a Mac), started
 * as whoever runs the tests on a free port of 127.0.0.1, with a host key and
 * an authorized key made here. It is a test fixture, never what DevHub runs.
 * The client is reached through a wrapper that adds `-F <config>`, so the
 * person's `~/.ssh/config` and the system's `ssh_config` are never read; the
 * wrapper is what `SshRuntime` is given, as it would be given `out/openssh/
 * bin/ssh`.
 *
 * No sshd, no bundled ssh, or a test user with no login shell is a failure,
 * never a skip: this is the only place the pinned binary meets a server
 * before a person's Mac does. The one exception is a build whose
 * `product.json` declares a tools release without OpenSSH
 * (`bundlesOpenssh`): it has no ssh to test, and is tested instead for
 * refusing every SSH Workspace, saying why, with an ssh on the PATH.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { createServer, connect, type AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/wire.js";
import { makeSocketDir } from "../../model/testScratch.js";
import { devhubProduct } from "../product.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	bundledSshPath,
	bundledToolsRelease,
	bundlesOpenssh,
} from "./bundledSsh.js";
import { SshRuntime, sshOptionArgv } from "./ssh.js";
import {
	controlDirectorySwept,
	controlStamp,
	forgetSshClients,
	onSshNotice,
	reportsOpenssh,
	sshClientReady,
} from "./sshClient.js";
import { readTailscaleCheck } from "./tailscaleCheck.js";
import { TmuxTerminalRuntime } from "../terminal/tmux.js";
import { socketName } from "../terminal/ports.js";
import { controlArgv } from "../terminal/attachments.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import { TmuxMachineStream } from "../pty/tmux/machineStream.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import { bundledTmux } from "../terminal/bundledTmux.js";

const SSHD = "/usr/sbin/sshd";
const SSH = bundledSshPath();
const VERSION = devhubProduct().opensshVersion ?? "";
const BUNDLED = bundlesOpenssh();

let scratch: string;
let sshd: ChildProcess | undefined;
let sshdLog = "";
/** The port with no banner, and the one whose every login says a Tailscale check. */
let port: number;
let bannerPort: number;

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port: free } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return free;
}

function run(
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			{ env, timeout: 20_000, encoding: "utf8" },
			(error, stdout, stderr) => {
				resolve({
					code:
						error === null
							? 0
							: typeof error.code === "number"
								? error.code
								: -1,
					stdout,
					stderr,
				});
			},
		);
	});
}

/**
 * A wrapper that runs DevHub's ssh with `config` as its only configuration,
 * named `ssh` in a directory of its own (so `sshHelperEnvironment` names
 * helpers beside it that are not there: nothing here needs one).
 */
async function client(name: string, config: string): Promise<string> {
	const directory = join(scratch, name, "bin");
	await mkdir(directory, { recursive: true });
	const configFile = join(scratch, name, "config");
	await writeFile(configFile, config, { mode: 0o600 });
	const wrapper = join(directory, "ssh");
	await writeFile(
		wrapper,
		`#!/bin/sh\nexec ${JSON.stringify(SSH)} -F ${JSON.stringify(configFile)} "$@"\n`,
		{ mode: 0o700 },
	);
	await chmod(wrapper, 0o700);
	return wrapper;
}

/** The `Host` blocks every client config here starts from. */
function hosts(extra = ""): string {
	const common = [
		"  HostName 127.0.0.1",
		`  User ${userInfo().username}`,
		`  IdentityFile ${join(scratch, "id_ed25519")}`,
		"  IdentitiesOnly yes",
		`  UserKnownHostsFile ${join(scratch, "known_hosts")}`,
		"  StrictHostKeyChecking yes",
		"  BatchMode yes",
	].join("\n");
	return (
		`${extra}Host real\n  Port ${String(port)}\n${common}\n\n` +
		`Host banner\n  Port ${String(bannerPort)}\n${common}\n\n` +
		`Host jumped\n  Port ${String(port)}\n  ProxyJump real\n${common}\n`
	);
}

function runtimeOver(
	wrapper: string,
	host: string,
): { runtime: SshRuntime; controlDirectory: string } {
	const controlDirectory = join(makeSocketDir("real"), "c");
	return {
		runtime: new SshRuntime({
			host,
			controlDirectory,
			sshPath: wrapper,
			sshVersion: VERSION,
			localEnvironment: { ...process.env, SHELL: "/bin/sh" },
		}),
		controlDirectory,
	};
}

function exec(runtime: SshRuntime, argv: readonly string[]) {
	return runtime.exec({
		argv,
		deadline: OperationDeadline.in(20_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 4096,
			stderrBytes: 4096,
			overflow: { kind: "truncate" },
		},
	});
}

beforeAll(async () => {
	forgetSshClients();
	if (!BUNDLED) return;
	// Failures, never skips.
	accessSync(SSH, constants.X_OK);
	if (!existsSync(SSHD)) {
		throw new Error(
			`no sshd at ${SSHD}: install openssh-server (scripts/test-local.sh ` +
				"provision does); DevHub's own ssh is tested against a real one",
		);
	}
	const shell = userInfo().shell ?? "";
	if (/nologin|false$/u.test(shell)) {
		throw new Error(
			`${userInfo().username} has no login shell (${shell}): run ` +
				"scripts/test-local.sh provision, which gives the test user /bin/sh",
		);
	}
	scratch = await mkdtemp(join("/tmp", "dh-sshd-"));
	port = await freePort();
	bannerPort = await freePort();
	const keygen = async (file: string) => {
		const made = await run("ssh-keygen", [
			"-q",
			"-t",
			"ed25519",
			"-N",
			"",
			"-f",
			file,
		]);
		if (made.code !== 0) throw new Error(`ssh-keygen: ${made.stderr}`);
	};
	await keygen(join(scratch, "host_ed25519"));
	await keygen(join(scratch, "id_ed25519"));
	await writeFile(
		join(scratch, "authorized_keys"),
		await readFile(join(scratch, "id_ed25519.pub")),
		{ mode: 0o600 },
	);
	const hostKey = (await readFile(join(scratch, "host_ed25519.pub"), "utf8"))
		.trim()
		.split(" ")
		.slice(0, 2)
		.join(" ");
	await writeFile(
		join(scratch, "known_hosts"),
		`[127.0.0.1]:${String(port)} ${hostKey}\n[127.0.0.1]:${String(bannerPort)} ${hostKey}\n`,
	);
	await writeFile(
		join(scratch, "banner"),
		"# Tailscale SSH requires an additional check.\n" +
			"# To authenticate, visit: https://login.tailscale.com/a/real-sshd\n",
	);
	const sshdConfig = [
		`Port ${String(port)}`,
		`Port ${String(bannerPort)}`,
		"ListenAddress 127.0.0.1",
		`HostKey ${join(scratch, "host_ed25519")}`,
		`PidFile ${join(scratch, "sshd.pid")}`,
		`AuthorizedKeysFile ${join(scratch, "authorized_keys")}`,
		// Not root: no PAM, and a scratch directory sshd's ownership rules
		// would refuse.
		...(process.getuid?.() === 0 ? [] : ["UsePAM no"]),
		"StrictModes no",
		"PasswordAuthentication no",
		"KbdInteractiveAuthentication no",
		"PubkeyAuthentication yes",
		"AllowTcpForwarding yes",
		"PermitRootLogin prohibit-password",
		`Match LocalPort ${String(bannerPort)}`,
		`  Banner ${join(scratch, "banner")}`,
		"",
	].join("\n");
	await writeFile(join(scratch, "sshd_config"), sshdConfig);
	const tested = await run(SSHD, ["-t", "-f", join(scratch, "sshd_config")]);
	if (tested.code !== 0) throw new Error(`sshd -t: ${tested.stderr}`);
	sshd = spawn(SSHD, ["-D", "-e", "-f", join(scratch, "sshd_config")], {
		stdio: ["ignore", "ignore", "pipe"],
	});
	sshd.stderr?.on("data", (chunk: Buffer) => {
		sshdLog += chunk.toString("utf8");
	});
	// Up when both ports answer.
	for (const wanted of [port, bannerPort]) {
		const started = Date.now();
		for (;;) {
			const up = await new Promise<boolean>((resolve) => {
				const socket = connect(wanted, "127.0.0.1");
				socket.once("connect", () => {
					socket.destroy();
					resolve(true);
				});
				socket.once("error", () => resolve(false));
			});
			if (up) break;
			if (sshd.exitCode !== null || Date.now() - started > 10_000) {
				throw new Error(`sshd did not start: ${sshdLog}`);
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}
}, 60_000);

afterAll(async () => {
	sshd?.kill();
	forgetSshClients();
	if (scratch !== undefined)
		await rm(scratch, { recursive: true, force: true });
});

describe.runIf(!BUNDLED)("a build declared without DevHub's ssh", () => {
	it("has none, and refuses an SSH Workspace saying why, never running the PATH's", async () => {
		expect(existsSync(SSH)).toBe(false);
		await expect(sshClientReady(SSH, VERSION, process.env)).rejects.toThrow(
			new RegExp(
				`has no ssh .* never one from the PATH\\. It was built with DevHub's ` +
					`tools-${bundledToolsRelease()}, which has no OpenSSH`,
				"u",
			),
		);
	});
});

describe.runIf(BUNDLED)("DevHub's own ssh, against a real sshd", () => {
	it("is the pinned OpenSSH, and runs with nothing from the environment", async () => {
		const said = await run(SSH, ["-V"], {});
		expect(said.code).toBe(0);
		expect(reportsOpenssh(said.stderr, VERSION)).toBe(true);
	});

	it("runs a command, names its control socket, and checks, forwards and exits it", async () => {
		const wrapper = await client("plain", hosts());
		const { runtime, controlDirectory } = runtimeOver(wrapper, "real");
		const result = await exec(runtime, ["/bin/echo", "over real ssh"]);
		expect(result.stdout.toString("utf8")).toBe("over real ssh\n");
		expect(runtime.reading().lastFailure).toBeUndefined();
		const options = sshOptionArgv(controlDirectory);

		// `-G` names the socket, `%C` expanded, as `#askControlSocket` reads it.
		const named = await run(wrapper, [...options, "-G", "real"]);
		const socket = /^controlpath (.+)$/mu.exec(named.stdout)?.[1]?.trim();
		expect(socket?.startsWith(`${controlDirectory}/`)).toBe(true);
		expect(existsSync(socket ?? "")).toBe(true);

		const check = await run(wrapper, [...options, "-O", "check", "real"]);
		expect(check.code).toBe(0);
		expect(check.stderr).toMatch(/^Master running \(pid=\d+\)/mu);

		// `-O forward -L` on the master, a byte through it, and `-O cancel`.
		const far = createServer((socket) => socket.end("through the forward"));
		await new Promise<void>((resolve) => far.listen(0, "127.0.0.1", resolve));
		const farPort = (far.address() as AddressInfo).port;
		const near = await freePort();
		const pair = `${String(near)}:127.0.0.1:${String(farPort)}`;
		const forwarded = await run(wrapper, [
			...options,
			"-O",
			"forward",
			"-L",
			pair,
			"real",
		]);
		expect(forwarded.code).toBe(0);
		const heard = await new Promise<string>((resolve, reject) => {
			let text = "";
			const socket = connect(near, "127.0.0.1");
			socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
			socket.on("end", () => resolve(text));
			socket.on("error", reject);
		});
		expect(heard).toBe("through the forward");
		const cancelled = await run(wrapper, [
			...options,
			"-O",
			"cancel",
			"-L",
			pair,
			"real",
		]);
		expect(cancelled.code).toBe(0);
		far.close();

		await runtime.dispose();
		expect(runtime.reading().lastFailure).toBeUndefined();
		const after = await run(wrapper, [...options, "-O", "check", "real"]);
		expect(after.code).toBe(255);
	}, 60_000);

	// The PTY server on a host (`docs/remote-ssh.md`): its tmux driven over
	// this ssh, and the machine's stream one control client on an ssh
	// session's pipes, as `machineWatch.ts` opens it.
	it("runs the PTY server on a host: a PTY spawned, typed to, read, streamed and killed over ssh", async () => {
		const tmux = bundledTmux();
		if (tmux === undefined)
			throw new Error("no bundled tmux to run on the host");
		const wrapper = await client("pty", hosts());
		const { runtime: host } = runtimeOver(wrapper, "real");
		const environment = await host.environment();
		const root = await realpath(await mkdtemp(join(scratch, "pty-root-")));
		const socket = `dhsshpty${String(process.pid)}`;
		const runtime = new TmuxTerminalRuntime({
			owner: "0123456789abcdef0123456789abcdef",
			named: () => ({ workspaces: new Set(), agents: new Set() }),
			context: { home: await host.home(), environment },
			tmux: { kind: "resolved", value: { path: tmux, basename: "tmux" } },
			// This run's socket directory, on the host as here
			// (`test/tmuxSockets.ts`): the server's socket goes with the run.
			tmuxEnvironment: { TMUX_TMPDIR: process.env.TMUX_TMPDIR ?? "" },
			shell: { path: "/bin/sh", basename: "sh" },
			tmuxArgs: [],
			effectiveSocketName: socketName(socket),
			timeoutMs: 20_000,
			scratchDirectory: root,
			host,
		});
		const server = new TmuxPtyServer(runtime);
		try {
			await server.spawn({
				id: "rssh00001",
				owner: { kind: "terminal" },
				workspaceId: "550e8400-e29b-41d4-a716-446655440000",
				root,
				command: {
					file: "/bin/sh",
					args: ["-c", 'while read line; do echo "heard: $line"; done'],
					env: {},
				},
				keepAfterExit: false,
			});
			const listed = await server.list();
			expect(listed.ptys.map((one) => [one.id, one.kind, one.cwd])).toEqual([
				["rssh00001", "terminal", root],
			]);

			const plan = runtime.ptyPlan({
				file: runtime.tmuxPath(),
				args: controlArgv(runtime.attachArgv(`=${PTY_SESSION}`)),
				pipes: true,
				cwd: runtime.contextHome,
				cols: 80,
				rows: 24,
				pixelWidth: 0,
				pixelHeight: 0,
				env: { ...runtime.tmuxEnv() },
			});
			if (plan === undefined) throw new Error("no plan for the host's stream");
			const child = spawn(plan.launch.file, [...plan.launch.args], {
				cwd: plan.launch.cwd,
				env: plan.launch.env as NodeJS.ProcessEnv,
				stdio: ["pipe", "pipe", "pipe"],
			});
			const anomalies: string[] = [];
			const stream = new TmuxMachineStream({
				process: {
					write: (text) => child.stdin.write(text),
					onData: (listener) =>
						child.stdout.on("data", (chunk: Buffer) =>
							listener(new Uint8Array(chunk)),
						),
					onExit: (listener) =>
						child.on("exit", (code) => listener(code ?? undefined)),
					kill: () => child.kill(),
				},
				ended: () => undefined,
				anomaly: (text) => anomalies.push(text),
			});
			try {
				let seen = "";
				const watched = await stream.watch("rssh00001", (event) => {
					if (event.kind === "output")
						seen += new TextDecoder().decode(event.bytes);
				});
				stream.input("rssh00001", { kind: "text", text: "over ssh\r" });
				const started = Date.now();
				while (!seen.includes("heard: over ssh")) {
					if (Date.now() - started > 10_000)
						throw new Error(`no echo over the host's stream; saw ${seen}`);
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
				expect((await server.text("rssh00001", "screen")).screen).toContain(
					"heard: over ssh",
				);
				watched.dispose();
				await server.kill("rssh00001");
				expect((await server.list()).ptys).toEqual([]);
				expect(anomalies).toEqual([]);
			} finally {
				child.kill();
				plan.ended();
			}
		} finally {
			// tmux leaves its socket file however its server ends; the run's
			// directory must be empty after it (`test/tmuxSockets.ts`).
			await runtime.runTmux(
				socketName(socket),
				["kill-server"],
				root,
				new CancellationToken(),
				OperationDeadline.in(20_000),
			);
			await rm(
				join(
					process.env.TMUX_TMPDIR ?? "",
					`tmux-${String(process.getuid?.() ?? 0)}`,
					socket,
				),
				{ force: true },
			);
			await host.dispose();
		}
	}, 60_000);

	it("carries a host's banner to stderr, where the Tailscale check is read", async () => {
		const wrapper = await client("with-banner", hosts());
		const said = await run(wrapper, ["-o", "LogLevel=INFO", "banner", "true"]);
		expect(said.code).toBe(0);
		expect(readTailscaleCheck(said.stderr)?.url).toBe(
			"https://login.tailscale.com/a/real-sshd",
		);
	}, 30_000);

	it("refuses Apple's UseKeychain with the fix, never as a host it cannot reach", async () => {
		const wrapper = await client(
			"keychain",
			hosts("Host *\n  UseKeychain yes\n  AddKeysToAgent yes\n\n"),
		);
		const { runtime } = runtimeOver(wrapper, "real");
		const failure = await exec(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(NamedFailure);
		const summary = (failure as NamedFailure).wire.summary;
		expect(summary).toContain("IgnoreUnknown UseKeychain");
		expect(summary).not.toContain("cannot reach");
		await runtime.dispose();
	}, 30_000);

	it("connects once IgnoreUnknown UseKeychain comes first, through a jump host too", async () => {
		const wrapper = await client(
			"ignored",
			hosts("IgnoreUnknown UseKeychain\nHost *\n  UseKeychain yes\n\n"),
		);
		for (const host of ["real", "jumped"]) {
			const { runtime } = runtimeOver(wrapper, host);
			const result = await exec(runtime, ["/bin/echo", host]);
			expect(result.stdout.toString("utf8")).toBe(`${host}\n`);
			await runtime.dispose();
		}
	}, 60_000);

	it("takes Compression and PKCS11Provider none without a word", async () => {
		const wrapper = await client("quiet", hosts());
		const said = await run(wrapper, [
			"-o",
			"Compression=yes",
			"-o",
			"PKCS11Provider=none",
			"real",
			"true",
		]);
		expect(said.code).toBe(0);
		expect(said.stderr).toBe("");
	}, 30_000);

	it("knows GSSAPI, as the OS's own ssh does, and says nothing of it", async () => {
		// Q5: linked against the OS's Kerberos on both platforms, so a
		// distribution's own `GSSAPIAuthentication yes` is an option it knows.
		const wrapper = await client(
			"gssapi",
			hosts(
				"Host *\n  GSSAPIAuthentication yes\n  GSSAPIDelegateCredentials no\n\n",
			),
		);
		const said: Array<[string, string | undefined]> = [];
		const stop = onSshNotice((source, text) => said.push([source, text]));
		const { runtime } = runtimeOver(wrapper, "real");
		const result = await exec(runtime, ["/bin/echo", "still"]);
		stop();
		expect(result.stdout.toString("utf8")).toBe("still\n");
		expect(result.stderr.toString("utf8")).toBe("");
		expect(
			said.filter(([source]) => source.startsWith("ssh-unsupported-option:")),
		).toEqual([]);
		await runtime.dispose();
	}, 30_000);

	it("reads this machine's own ssh_config without a word, on the argv DevHub runs", async () => {
		// No `-F`: the system's `/etc/ssh/ssh_config` (Ubuntu's sets
		// GSSAPIAuthentication) and the user's are read, as for a person's
		// host. Only what reaching this sshd needs is added, as options.
		const directory = join(makeSocketDir("real-system"), "c");
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const reach = [
			...sshOptionArgv(directory),
			"-o",
			`Port=${String(port)}`,
			"-o",
			`User=${userInfo().username}`,
			"-o",
			`IdentityFile=${join(scratch, "id_ed25519")}`,
			"-o",
			"IdentitiesOnly=yes",
			"-o",
			`UserKnownHostsFile=${join(scratch, "known_hosts")}`,
			"-o",
			"StrictHostKeyChecking=yes",
		];
		const said = await run(SSH, [
			...reach,
			"127.0.0.1",
			"--",
			"echo through the system config",
		]);
		// The master it left is ended on the same options: its socket's
		// name is a hash of the host, the port and the user, and without
		// them `-O exit` asks a socket that is not there and the master
		// (and its session in the sshd) outlive the run.
		const ended = await run(SSH, [...reach, "-O", "exit", "127.0.0.1"]);
		expect(ended.code, ended.stderr).toBe(0);
		expect(said.stderr).not.toContain("Unsupported option");
		expect(said.stderr).toBe("");
		expect(said.stdout).toBe("through the system config\n");
		expect(said.code).toBe(0);
	}, 30_000);

	it("stops a master an earlier ssh left, and its live session runs on", async () => {
		// §7: a master made outside DevHub's sweep (no stamp), with a session
		// open on it. `-O stop` stops the master listening; the session ends
		// on its own, whole.
		const wrapper = await client("sweep", hosts());
		const directory = makeSocketDir("sweep-real");
		const socket = join(directory, "earlier");
		const master = await run(wrapper, [
			"-o",
			"ControlMaster=yes",
			"-o",
			`ControlPath="${socket}"`,
			"-o",
			"ControlPersist=yes",
			"-N",
			"-f",
			"real",
		]);
		expect(master.code).toBe(0);
		expect(existsSync(socket)).toBe(true);
		const session = run(wrapper, [
			"-o",
			`ControlPath="${socket}"`,
			"real",
			"sleep 2; echo survived",
		]);
		await new Promise((resolve) => setTimeout(resolve, 500));
		forgetSshClients();
		expect(
			await controlDirectorySwept(
				directory,
				wrapper,
				controlStamp(VERSION, "4"),
				{},
			),
		).toEqual([]);
		// Nothing new is adopted: the socket is gone at once.
		expect(existsSync(socket)).toBe(false);
		const ended = await session;
		expect(ended.stdout).toBe("survived\n");
		expect(ended.code).toBe(0);
		await rm(directory, { recursive: true, force: true });
	}, 30_000);
});
