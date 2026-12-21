/**
 * DevHub's own ssh, before any host: that the client is the pinned one, that
 * no other ssh is ever run in its place, that every ssh it runs names DevHub's
 * own helpers, and that masters an earlier ssh left are stopped once
 * (`sshClient.ts`, `bundledSsh.ts`; `docs/remote-ssh.md`, "DevHub's own ssh").
 *
 * Against fake ssh programs. The real binary against a real sshd is
 * `realSshd.test.ts`.
 */

import { createServer, type Server } from "node:net";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/wire.js";
import { makeSocketDir } from "../../model/testScratch.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { bundledSshPath, sshHelperEnvironment } from "./bundledSsh.js";
import {
	FAKE_SSH,
	FAKE_SSH_VERSION,
	FAKE_SSH_VERSION_LINE,
} from "./fakeSsh.fixture.js";
import { SshRuntime } from "./ssh.js";
import {
	CONTROL_STAMP,
	controlDirectorySwept,
	controlStamp,
	forgetSshClients,
	onSshNotice,
	reportsOpenssh,
	sayUnsupportedOptions,
	sshClientReady,
	stopMasterArgv,
} from "./sshClient.js";

let bin: string;
let sockets: string;

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-ssh-client-"));
	sockets = makeSocketDir("sshc");
});
afterAll(async () => {
	await rm(bin, { recursive: true, force: true });
	await rm(sockets, { recursive: true, force: true });
});
afterEach(() => {
	forgetSshClients();
});

async function program(name: string, body: string): Promise<string> {
	const path = join(bin, name);
	await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
	await chmod(path, 0o700);
	return path;
}

/** Every notice said while `body` runs. */
async function noticesDuring(
	body: () => Promise<unknown>,
): Promise<Array<[string, string | undefined]>> {
	const said: Array<[string, string | undefined]> = [];
	const stop = onSshNotice((source, text) => said.push([source, text]));
	try {
		await body();
	} finally {
		stop();
	}
	return said;
}

describe("the bundled ssh's place", () => {
	it("is out/openssh/bin/ssh in the app, and its helpers are beside it", () => {
		expect(
			bundledSshPath("/Applications/DevHub.app/Contents/Resources/app"),
		).toBe(
			"/Applications/DevHub.app/Contents/Resources/app/out/openssh/bin/ssh",
		);
		// Never Apple's `/usr/libexec` helpers, which the binary's compiled-in
		// paths would otherwise name.
		expect(sshHelperEnvironment("/app/out/openssh/bin/ssh")).toEqual({
			SSH_PKCS11_HELPER: "/app/out/openssh/libexec/ssh-pkcs11-helper",
			SSH_SK_HELPER: "/app/out/openssh/libexec/ssh-sk-helper",
		});
	});

	it("reads OpenSSH's -V line, and nothing that only begins like it", () => {
		expect(reportsOpenssh("OpenSSH_10.6p2, LibreSSL 4.4.1\n", "10.6p2")).toBe(
			true,
		);
		expect(reportsOpenssh("OpenSSH_10.6p21, LibreSSL 4.4.1", "10.6p2")).toBe(
			false,
		);
		expect(reportsOpenssh("OpenSSH_9.9p1, LibreSSL 3.3.6", "10.6p2")).toBe(
			false,
		);
		expect(reportsOpenssh("", "10.6p2")).toBe(false);
	});
});

describe("the client, checked at its first use", () => {
	it("refuses an ssh that is another version, by name, and says so once", async () => {
		const path = await program(
			"ssh-old",
			"echo 'OpenSSH_9.9p1, LibreSSL 3.3.6' >&2",
		);
		let failure: unknown;
		const said = await noticesDuring(async () => {
			failure = await sshClientReady(path, "10.6p2", {}).catch(
				(error: unknown) => error,
			);
		});
		expect(failure).toBeInstanceOf(NamedFailure);
		const summary = (failure as NamedFailure).wire.summary;
		expect(summary).toContain('reports "OpenSSH_9.9p1, LibreSSL 3.3.6"');
		expect(summary).toContain("expected OpenSSH_10.6p2");
		expect(said).toEqual([["ssh-client", summary]]);
		// A refusal is not kept: the client put right is asked again, and passes.
		await writeFile(
			path,
			"#!/bin/sh\necho 'OpenSSH_10.6p2, LibreSSL 4.4.1' >&2\n",
			{
				mode: 0o700,
			},
		);
		await expect(sshClientReady(path, "10.6p2", {})).resolves.toBeUndefined();
		// A yes is kept: the program is not run again.
		await rm(path);
		await expect(sshClientReady(path, "10.6p2", {})).resolves.toBeUndefined();
	});

	it("refuses one that does not start, and one that is not there", async () => {
		const failing = await program(
			"ssh-fails",
			"echo 'cannot execute' >&2\nexit 126",
		);
		await expect(sshClientReady(failing, "10.6p2", {})).rejects.toThrow(
			/did not start \(exit 126: cannot execute\); expected OpenSSH_10\.6p2/u,
		);
		const missing = join(bin, "no-such-ssh");
		await expect(sshClientReady(missing, "10.6p2", {})).rejects.toThrow(
			/has no ssh .* never one from the PATH/u,
		);
	});

	it("says one it may not run as missing too, and checks it again once it may", async () => {
		// No execute bit: the spawn's EACCES, the same as a missing one.
		const path = await program("ssh-not-executable", FAKE_SSH);
		await chmod(path, 0o600);
		await expect(sshClientReady(path, FAKE_SSH_VERSION, {})).rejects.toThrow(
			/has no ssh .* never one from the PATH/u,
		);
		await chmod(path, 0o700);
		await expect(
			sshClientReady(path, FAKE_SSH_VERSION, {}),
		).resolves.toBeUndefined();
	});

	it("refuses a path with a space, which every jump host would trip on", async () => {
		const spaced = join(bin, "with space");
		await mkdir(spaced, { recursive: true });
		const path = join(spaced, "ssh");
		await writeFile(path, FAKE_SSH, { mode: 0o700 });
		await expect(sshClientReady(path, FAKE_SSH_VERSION, {})).rejects.toThrow(
			/has a space in it: OpenSSH puts its own path into a ProxyJump/u,
		);
	});

	it("refuses a build that pins no version", async () => {
		const path = await program("ssh-unpinned", FAKE_SSH_VERSION_LINE);
		await expect(sshClientReady(path, "", {})).rejects.toThrow(
			/pins no OpenSSH version/u,
		);
	});

	it("takes down its notice once the client answers", async () => {
		const path = await program("ssh-good", FAKE_SSH_VERSION_LINE);
		const said = await noticesDuring(() =>
			sshClientReady(path, FAKE_SSH_VERSION, {}),
		);
		expect(said).toEqual([["ssh-client", undefined]]);
	});
});

describe("a runtime's ssh", () => {
	it("is the one it was given, never one first on the PATH", async () => {
		// An ssh on the PATH that would leave a mark, and the bundled one that
		// works: every operation runs the bundled one.
		const pathDirectory = await mkdtemp(join(tmpdir(), "devhub-path-ssh-"));
		const mark = join(pathDirectory, "ran");
		await writeFile(
			join(pathDirectory, "ssh"),
			`#!/bin/sh\n: > ${JSON.stringify(mark)}\nexit 255\n`,
			{ mode: 0o700 },
		);
		const bundled = join(bin, "bundled-ssh");
		await writeFile(bundled, FAKE_SSH, { mode: 0o700 });
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: join(makeSocketDir("sshp"), "c"),
			sshPath: bundled,
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: {
				...process.env,
				SHELL: "/bin/sh",
				PATH: `${pathDirectory}:${process.env["PATH"] ?? ""}`,
			},
		});
		const result = await runtime.exec({
			argv: ["/bin/echo", "here"],
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		expect(result.stdout.toString("utf8")).toBe("here\n");
		await runtime.dispose();
		expect(existsSync(mark)).toBe(false);
		await rm(pathDirectory, { recursive: true, force: true });
	});

	it("says a client that went away as missing, and checks it again once it is back", async () => {
		// The spawn's own ENOENT is DevHub's ssh gone, never a program missing
		// on the host (`unavailable`).
		const path = join(
			bin,
			`ssh-comes-and-goes-${String(Math.random()).slice(2)}`,
		);
		await writeFile(path, FAKE_SSH, { mode: 0o700 });
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: join(makeSocketDir("sshg"), "c"),
			sshPath: path,
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: { ...process.env, SHELL: "/bin/sh" },
		});
		const echo = () =>
			runtime.exec({
				argv: ["/bin/echo", "here"],
				deadline: OperationDeadline.in(10_000),
				cancel: new CancellationToken(),
				limits: {
					stdoutBytes: 4096,
					stderrBytes: 4096,
					overflow: { kind: "truncate" },
				},
			});
		expect((await echo()).stdout.toString("utf8")).toBe("here\n");
		await rm(path);
		const failure = await echo().catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(NamedFailure);
		expect((failure as NamedFailure).wire.summary).toContain(
			`has no ssh (${path} is missing)`,
		);
		expect(runtime.reading().lastFailure).toContain("has no ssh");
		// Gone is not kept: the client back, the next command checks and runs.
		await writeFile(path, FAKE_SSH, { mode: 0o700 });
		expect((await echo()).stdout.toString("utf8")).toBe("here\n");
		await runtime.dispose();
	});

	it("names DevHub's own helpers on every ssh it runs", async () => {
		// `-V`, `-G`, the command, `-O check`, `-O exit`: each one is a spawn,
		// and each is logged with what it was given.
		const log = join(bin, `helpers-${String(Math.random()).slice(2)}.log`);
		const fake = join(bin, "fake-for-helpers");
		await writeFile(fake, FAKE_SSH, { mode: 0o700 });
		const wrapper = await program(
			`ssh-helpers-${String(Math.random()).slice(2)}`,
			`printf '%s|%s|%s\\n' "$1" "$SSH_PKCS11_HELPER" "$SSH_SK_HELPER" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(fake)} "$@"`,
		);
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: join(makeSocketDir("sshh"), "c"),
			sshPath: wrapper,
			sshVersion: FAKE_SSH_VERSION,
			// What the person's own environment says is not what ssh gets.
			localEnvironment: {
				...process.env,
				SHELL: "/bin/sh",
				SSH_PKCS11_HELPER: "/usr/libexec/ssh-pkcs11-helper",
				SSH_SK_HELPER: "/usr/libexec/ssh-sk-helper",
			},
		});
		await runtime.exec({
			argv: ["/bin/true"],
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		const fromHere = await runtime.commandFromHere({
			file: "/bin/true",
			args: [],
			env: {},
		});
		await runtime.dispose();
		const own = sshHelperEnvironment(wrapper);
		expect(fromHere.env).toEqual(own);
		const lines = (await readFile(log, "utf8")).trim().split("\n");
		expect(lines.length).toBeGreaterThanOrEqual(3);
		expect(lines[0]?.startsWith("-V|")).toBe(true);
		for (const line of lines) {
			expect(line.split("|").slice(1)).toEqual([
				own.SSH_PKCS11_HELPER,
				own.SSH_SK_HELPER,
			]);
		}
	});

	it("needs a path: there is no default ssh", () => {
		const options = {
			host: "build-box.example.com",
			controlDirectory: "/tmp/devhub-no-ssh",
			sshVersion: FAKE_SSH_VERSION,
		};
		// Never constructed: the point is that it does not compile.
		// @ts-expect-error -- `sshPath` is required: no `ssh` from the PATH.
		const make = () => new SshRuntime(options);
		expect(typeof make).toBe("function");
	});
});

/** The stamp a client of this version from one tools build writes. */
const STAMP = controlStamp(FAKE_SSH_VERSION, "4");

describe("the masters an earlier ssh left", () => {
	/**
	 * A control directory with a socket in it, listening, and an ssh whose
	 * `-O stop` does what `mode` says: `stopped` (the master stops listening
	 * and unlinks its socket), `dead` (nothing answers), `refused`.
	 */
	async function directoryWithMaster(
		mode: "stopped" | "dead" | "refused",
	): Promise<{
		directory: string;
		socket: string;
		ssh: string;
		log: string;
		server: Server;
	}> {
		const directory = makeSocketDir("sweep");
		const socket = join(directory, "a1b2c3");
		const server = createServer();
		await new Promise<void>((resolve) => server.listen(socket, resolve));
		const log = join(directory, "argv.log");
		const answer = {
			stopped: `rm -f "$socket"; echo 'Stop listening request sent.'; exit 0`,
			dead: `echo "Control socket connect($socket): Connection refused" >&2; exit 255`,
			refused: `echo 'mux_client_request_stop: master refused' >&2; exit 255`,
		}[mode];
		const ssh = await program(
			`ssh-sweep-${mode}-${String(Math.random()).slice(2)}`,
			`${FAKE_SSH_VERSION_LINE}
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
socket=''
while [ $# -gt 0 ]; do case "$1" in -o) socket="\${2#ControlPath=}"; socket="\${socket#\\"}"; socket="\${socket%\\"}"; shift 2;; *) shift;; esac; done
${answer}`,
		);
		return { directory, socket, ssh, log, server };
	}

	it("asks each to stop when no stamp says which ssh made them", async () => {
		const { directory, socket, ssh, log, server } =
			await directoryWithMaster("stopped");
		const refused = await controlDirectorySwept(directory, ssh, STAMP, {});
		server.close();
		expect(refused).toEqual([]);
		// `-F none`: the person's config cannot stop the stop. `-O stop`, not
		// `-O exit`: live sessions on it run on.
		expect((await readFile(log, "utf8")).trim()).toBe(
			stopMasterArgv(socket).join(" "),
		);
		expect(stopMasterArgv(socket)).toEqual([
			"-F",
			"none",
			"-o",
			`ControlPath="${socket}"`,
			"-O",
			"stop",
			"_",
		]);
		expect(existsSync(socket)).toBe(false);
		expect(
			(await readFile(join(directory, CONTROL_STAMP), "utf8")).trim(),
		).toBe(STAMP);
		await rm(directory, { recursive: true, force: true });
	});

	it("leaves a directory alone once its stamp is this version", async () => {
		const { directory, socket, ssh, log, server } =
			await directoryWithMaster("stopped");
		await writeFile(join(directory, CONTROL_STAMP), `${STAMP}\n`);
		expect(await controlDirectorySwept(directory, ssh, STAMP, {})).toEqual([]);
		expect(existsSync(log)).toBe(false);
		// Before the close: closing a listener unlinks its socket.
		expect(existsSync(socket)).toBe(true);
		server.close();
		await rm(directory, { recursive: true, force: true });
	});

	it("stops those another build made, after an update", async () => {
		// The same OpenSSH from another tools build (another key) is another build.
		const { directory, ssh, log, server } =
			await directoryWithMaster("stopped");
		await writeFile(
			join(directory, CONTROL_STAMP),
			`${controlStamp(FAKE_SSH_VERSION, "3")}\n`,
		);
		expect(await controlDirectorySwept(directory, ssh, STAMP, {})).toEqual([]);
		server.close();
		expect(await readFile(log, "utf8")).toContain("-O stop");
		expect(
			(await readFile(join(directory, CONTROL_STAMP), "utf8")).trim(),
		).toBe(STAMP);
		await rm(directory, { recursive: true, force: true });
	});

	it("removes a socket nothing answers on", async () => {
		const { directory, socket, ssh, server } =
			await directoryWithMaster("dead");
		server.close();
		expect(await controlDirectorySwept(directory, ssh, STAMP, {})).toEqual([]);
		expect(existsSync(socket)).toBe(false);
		await rm(directory, { recursive: true, force: true });
	});

	it("says a master that would not stop, and asks again next time", async () => {
		const { directory, socket, ssh, log, server } =
			await directoryWithMaster("refused");
		let refused: readonly string[] = [];
		const said = await noticesDuring(async () => {
			refused = await controlDirectorySwept(directory, ssh, STAMP, {});
		});
		expect(refused).toEqual([
			`${socket}: mux_client_request_stop: master refused`,
		]);
		expect(said).toHaveLength(1);
		expect(said[0]?.[0]).toBe(`ssh-sweep:${directory}`);
		expect(said[0]?.[1]).toContain(
			"could not stop 1 ssh master an earlier ssh left",
		);
		// No stamp, and not kept: the next ssh asks again.
		expect(existsSync(join(directory, CONTROL_STAMP))).toBe(false);
		await controlDirectorySwept(directory, ssh, STAMP, {});
		expect(
			(await readFile(log, "utf8"))
				.trim()
				.split("\n")
				.filter((line) => line.includes("-O stop")),
		).toHaveLength(2);
		server.close();
		await rm(directory, { recursive: true, force: true });
	});

	it("says a sweep that could not run, and sweeps again next time", async () => {
		// The directory is a file: the stamp cannot be read (ENOTDIR).
		const parent = makeSocketDir("sweep-fail");
		const directory = join(parent, "c");
		await writeFile(directory, "not a directory");
		const ssh = await program("ssh-sweep-unused", FAKE_SSH_VERSION_LINE);
		let failure: unknown;
		const said = await noticesDuring(async () => {
			failure = await controlDirectorySwept(directory, ssh, STAMP, {}).catch(
				(error: unknown) => error,
			);
		});
		expect(failure).toBeInstanceOf(NamedFailure);
		const summary = (failure as NamedFailure).wire.summary;
		expect(summary).toContain(`could not check ${directory} for ssh masters`);
		expect(summary).toContain("ENOTDIR");
		expect(said).toEqual([[`ssh-sweep:${directory}`, summary]]);
		// Not kept: once the directory is one, it is swept.
		await rm(directory);
		await mkdir(directory, { mode: 0o700 });
		expect(await controlDirectorySwept(directory, ssh, STAMP, {})).toEqual([]);
		expect(
			(await readFile(join(directory, CONTROL_STAMP), "utf8")).trim(),
		).toBe(STAMP);
		await rm(parent, { recursive: true, force: true });
	});

	it("says a client gone mid-sweep as a build without one, and asks again", async () => {
		const { directory, socket, ssh, server } =
			await directoryWithMaster("stopped");
		const gone = join(bin, "ssh-gone-before-the-sweep");
		await expect(
			controlDirectorySwept(directory, gone, STAMP, {}),
		).rejects.toThrow(/has no ssh .* never one from the PATH/u);
		expect(existsSync(socket)).toBe(true);
		expect(await controlDirectorySwept(directory, ssh, STAMP, {})).toEqual([]);
		server.close();
		await rm(directory, { recursive: true, force: true });
	});

	it("is swept once, before a runtime's first ssh there", async () => {
		const { directory, ssh, log, server } =
			await directoryWithMaster("stopped");
		const runtime = (host: string) =>
			new SshRuntime({
				host,
				controlDirectory: directory,
				sshPath: ssh,
				sshVersion: FAKE_SSH_VERSION,
				localEnvironment: { ...process.env, SHELL: "/bin/sh" },
			});
		// Two hosts, one directory: their first ssh each waits on one sweep.
		await Promise.all([
			runtime("one.example.com").dispose(),
			runtime("two.example.com").dispose(),
		]);
		server.close();
		const lines = (await readFile(log, "utf8")).trim().split("\n");
		expect(lines.filter((line) => line.includes("-O stop"))).toHaveLength(1);
		// The stop came before either runtime's own `-O exit`.
		expect(lines[0]).toContain("-O stop");
		await rm(directory, { recursive: true, force: true });
	});
});

describe("an option DevHub's ssh was built without", () => {
	it("is an error once per config line, said once", async () => {
		const stderr = [
			'/etc/ssh/ssh_config line 5: Unsupported option "gssapiauthentication"',
			"Welcome",
			'/etc/ssh/ssh_config line 5: Unsupported option "gssapiauthentication"',
			'/home/me/.ssh/config line 9: Unsupported option "usekeychain"',
		].join("\n");
		let first: string[] = [];
		let again: string[] = [];
		const said = await noticesDuring(async () => {
			first = sayUnsupportedOptions(stderr);
			again = sayUnsupportedOptions(stderr);
		});
		expect(first).toHaveLength(2);
		expect(again).toEqual([]);
		expect(said.map(([source]) => source)).toEqual([
			"ssh-unsupported-option:/etc/ssh/ssh_config line 5: gssapiauthentication",
			"ssh-unsupported-option:/home/me/.ssh/config line 9: usekeychain",
		]);
		expect(said[0]?.[1]).toContain("a fault in DevHub's build of OpenSSH");
	});
});
