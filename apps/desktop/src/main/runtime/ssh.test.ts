/**
 * The remote runtime, run against an ssh that is not one.
 *
 * The contract suite is the point of this file: `describeRuntimeContract` is
 * the definition of `Runtime`, and running it against `SshRuntime` is the only
 * way the seam's promise — *a feature that works on one machine works on the
 * other* — is checked rather than asserted. The ssh it runs against is a
 * shell script that interprets `ssh [-o …] host -- <command>` by
 * running the command here, so the whole contract runs on a laptop with no
 * sshd, no key and no network, and it exercises the part that is actually
 * DevHub's: the composition of the remote command line. What it deliberately
 * does not exercise is OpenSSH's own behaviour, which is why the option set
 * and the control-path arithmetic (`sshOptions.test.ts`) and the failure
 * sentences below are asserted directly. The parts a runtime is made of have
 * tests of their own beside them.
 */

import { fakeOf } from "../../model/fake.testKit.js";
import { describeRuntimeContract } from "./runtime.contract.suite.js";
import {
	bin,
	control,
	FAKE_ENVIRONMENT,
	FAKE_TMUX,
	fakeRuntime,
	refusing,
	run,
	withFakeSsh,
} from "./sshRuntime.testKit.js";
import { describeHostLink } from "../agent/conversation/hostLink.suite.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failureText, NamedFailure } from "../../model/failure.js";
import {
	configRejectedFailure,
	hostKeyChangedFailure,
	hostKeyFailure,
	unauthenticatedFailure,
	unreachableFailure,
} from "./sshFailures.js";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FAKE_SSH_VERSION, FAKE_SSH_VERSION_LINE } from "./fakeSsh.fixture.js";
import { SshRuntime } from "./ssh.js";
import type { Pty, PtyLaunch } from "../terminal/pty.js";
import { tmpdir } from "node:os";

withFakeSsh();

describeRuntimeContract("ssh", fakeRuntime);

// A GUI Agent's host, followed and written to through the same fake ssh: the
// host process and its files are on this machine either way, so what this
// adds over the local suite is exactly the transport — `ssh -T`, the stdin
// that tells the far side DevHub let go, and the composed remote script.
describeHostLink("ssh", fakeRuntime);

describe("a host DevHub cannot log into", () => {
	it("says so in one sentence, and says the editor is not the problem", async () => {
		const runtime = await refusing("dev@host: Permission denied (publickey).");
		const failure = await run(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(NamedFailure);
		expect((failure as NamedFailure).wire.summary).toBe(
			unauthenticatedFailure("build-box.example.com").wire.summary,
		);
		expect(failureText(failure)).toContain("ssh-copy-id");
		expect(failureText(failure)).toContain("build-box.example.com");
	});

	it("tells an unknown host key apart, because it is a different fix", async () => {
		const runtime = await refusing("Host key verification failed.");
		const failure = await run(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		expect((failure as NamedFailure).wire.summary).toBe(
			hostKeyFailure("build-box.example.com").wire.summary,
		);
	});

	it("never reads a changed host key as a new host: it says what it may mean", async () => {
		const runtime = await refusing(
			[
				"@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @",
				"Host key for build-box.example.com has changed and you have requested strict checking.",
				"Host key verification failed.",
			].join("\n"),
		);
		const failure = await run(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		const summary = (failure as NamedFailure).wire.summary;
		expect(summary).toBe(
			hostKeyChangedFailure("build-box.example.com").wire.summary,
		);
		expect(summary).toContain("初めてのホストではありません");
		expect(summary).toContain("ssh-keygen -R build-box.example.com");
	});

	it("passes ssh's own last line through for everything else", async () => {
		const runtime = await refusing(
			"ssh: connect to host build-box.example.com port 22: Connection refused",
		);
		const failure = await run(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		expect((failure as NamedFailure).wire.summary).toBe(
			unreachableFailure(
				"build-box.example.com",
				"ssh: connect to host build-box.example.com port 22: Connection refused",
			).wire.summary,
		);
		expect(failureText(failure)).toContain("Connection refused");
	});

	it("on a Mac, names the Keychain first, which ssh-copy-id would not fix", () => {
		// DevHub's ssh cannot read a passphrase from the Keychain, so a key
		// that is on the host but only in the Keychain is refused: the fix is
		// the agent, not another copy of the key.
		const mac = unauthenticatedFailure("build-box.example.com", "darwin").wire
			.summary;
		expect(mac).toContain("/usr/bin/ssh-add --apple-use-keychain ~/.ssh/<鍵>");
		expect(mac.indexOf("--apple-use-keychain")).toBeLessThan(
			mac.indexOf("ssh-copy-id"),
		);
		const linux = unauthenticatedFailure("build-box.example.com", "linux").wire
			.summary;
		expect(linux).not.toContain("Keychain");
		expect(linux).toContain("ssh-copy-id build-box.example.com");
	});

	it("tells a config DevHub's ssh refuses apart from a host it cannot reach", async () => {
		// Apple's `UseKeychain` with no `IgnoreUnknown` in front of it: exactly
		// what to add, never "cannot reach".
		const runtime = await refusing(
			"/Users/dev/.ssh/config: line 4: Bad configuration option: usekeychain\n" +
				"/Users/dev/.ssh/config: terminating, 1 bad configuration options",
		);
		const failure = await run(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		expect(failure).toBeInstanceOf(NamedFailure);
		const said = (failure as NamedFailure).wire.summary;
		expect(said).toContain("IgnoreUnknown UseKeychain");
		expect(said).toContain("~/.ssh/config の最初の行");
		expect(said).not.toContain("cannot reach");
		expect(runtime.reading().lastFailure).toContain(
			"IgnoreUnknown UseKeychain",
		);
	});

	it("reads a config refused by a command's ssh as the config's, not the host's", async () => {
		// `-G` read the config and named the socket; the command's ssh
		// (through a jump, which reads it again) refused it.
		const name = `ssh-config-${String(Math.random()).slice(2)}`;
		await writeFile(
			join(bin, name),
			`#!/bin/sh
${FAKE_SSH_VERSION_LINE}
case " $* " in *" -G "*) echo "controlpath ${control}/fake-master"; exit 0;; esac
echo "/home/dev/.ssh/config line 9: Bad key types '+ssh-dss'." >&2
echo "Connection closed by UNKNOWN port 65535" >&2
exit 255
`,
			{ mode: 0o700 },
		);
		await chmod(join(bin, name), 0o700);
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, name),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
			tmux: FAKE_TMUX,
		});
		const failure = await run(runtime, ["/bin/true"]).catch(
			(error: unknown) => error,
		);
		const said = (failure as NamedFailure).wire.summary;
		expect(said).toContain("ssh の設定を受け付けなかった");
		expect(said).toContain("Bad key types '+ssh-dss'");
		expect(said).not.toContain("cannot reach");
	});

	it("quotes any other refused line, through a jump's own closing line too", () => {
		const stderr =
			"/home/dev/.ssh/config line 9: Bad key types '+ssh-dss'.\n" +
			"Connection closed by UNKNOWN port 65535";
		const said = configRejectedFailure("build-box.example.com", 255, stderr)
			?.wire.summary;
		expect(said).toContain("Bad key types '+ssh-dss'");
		expect(said).toContain("ssh の設定を受け付けなかった");
		expect(
			configRejectedFailure(
				"build-box.example.com",
				255,
				"/home/dev/.ssh/config: terminating, 2 bad configuration options",
			)?.wire.summary,
		).toContain("terminating, 2 bad configuration options");
		// A remote command's own 255, or a refusal that is not the config's.
		expect(
			configRejectedFailure("build-box.example.com", 255, "Permission denied"),
		).toBeUndefined();
		expect(
			configRejectedFailure("build-box.example.com", 1, stderr),
		).toBeUndefined();
	});

	it("reads as disconnected afterwards, and says what went wrong", async () => {
		const runtime = await refusing("dev@host: Permission denied (publickey).");
		await run(runtime, ["/bin/true"]).catch(() => undefined);
		const reading = runtime.reading();
		expect(reading.id).toBe("ssh:build-box.example.com");
		expect(reading.connected).toBe(false);
		// On a Mac the keychain's reason comes between the two
		// (`unauthenticatedFailure`).
		expect(reading.lastFailure).toContain(
			"パスワードなしでは build-box.example.com でコマンドを実行できません。",
		);
		expect(reading.lastFailure).toContain(
			"build-box.example.com 用の鍵を登録し（ssh-copy-id build-box.example.com）、ワークスペースを開き直してください。",
		);
	});
});

describe("the connection", () => {
	it("reads as connected once something has run on it", async () => {
		const runtime = fakeRuntime();
		await run(runtime, ["/bin/echo", "hi"]);
		expect(runtime.reading().connected).toBe(true);
	});

	it("is let go of, rather than left to time out", async () => {
		const runtime = fakeRuntime();
		await run(runtime, ["/bin/echo", "hi"]);
		await runtime.dispose();
		expect(runtime.reading().connected).toBe(false);
	});

	it("keeps a reconcile cadence between its floor and its ceiling", () => {
		const runtime = fakeRuntime();
		const { reconcileIntervalMs, headWatchPollMs } = runtime.cadence;
		// The bound is the property worth having, not the number: a duty cycle
		// of one eighth, whatever the link does.
		expect(reconcileIntervalMs).toBeGreaterThanOrEqual(500);
		expect(reconcileIntervalMs).toBeLessThanOrEqual(3000);
		// Not `undefined`: there is no inotify across a network, and pretending
		// otherwise is the one thing `watchGitDirectory` exists to refuse.
		expect(headWatchPollMs).toBeGreaterThan(0);
	});
});

describe("a pseudo-terminal on the other machine", () => {
	it("forces a tty and wraps the argv the local one would have run", async () => {
		let launched: PtyLaunch | undefined;
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
			tmux: FAKE_TMUX,
			ptyFactory: (launch) => {
				launched = launch;
				// `onExit` is no longer optional decoration: a pty holds one of
				// the master's sessions for its whole life and gives it back
				// here. See `MuxSessions`.
				return fakeOf<Pty>("Pty", { onExit: () => {} });
			},
		});
		// The machine is reached before a pane is opened on it, always: the
		// adapter that opens one is built out of its `$HOME` and its resolved
		// programs. Saying so here rather than letting `spawnPty` invent an
		// environment is the same rule as the throw it would otherwise hit.
		await runtime.home();
		runtime.spawnPty({
			file: "/usr/bin/tmux",
			args: ["-L", "devhub", "attach"],
			cwd: "/srv/app",
			cols: 80,
			rows: 24,
			pixelWidth: 0,
			pixelHeight: 0,
			env: { TERM: "xterm-256color" },
		});
		expect(launched?.file).toBe(join(bin, "ssh"));
		// Without `-tt` a non-interactive remote command gets no pty and tmux
		// refuses to attach.
		expect(launched?.args).toContain("-tt");
		const script = launched?.args.at(-1) ?? "";
		expect(script).toContain(`exec '/usr/bin/tmux' '-L' 'devhub' 'attach'`);
		expect(script).toContain(`cd -P -- '/srv/app'`);
		expect(script).toContain(`export TERM='xterm-256color'`);
	});

	it("is ended with the machine, and not when it has ended before", async () => {
		const killed: number[] = [];
		const exits: (() => void)[] = [];
		const runtime = new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: FAKE_ENVIRONMENT,
			tmux: FAKE_TMUX,
			ptyFactory: () => {
				const nth = exits.length;
				return fakeOf<Pty>("Pty", {
					onExit: (listener: () => void) => exits.push(listener),
					kill: () => killed.push(nth),
				});
			},
		});
		await runtime.home();
		for (let nth = 0; nth < 2; nth += 1)
			runtime.spawnPty({
				file: "/usr/bin/tmux",
				args: ["attach"],
				cwd: "/srv/app",
				cols: 80,
				rows: 24,
				pixelWidth: 0,
				pixelHeight: 0,
				env: {},
			});
		exits[0]?.();
		await runtime.dispose();
		expect(killed).toEqual([1]);
	});
});

/**
 * An MCP sign-in's callback port (`Runtime.forwardLoopbackPort`): the
 * browser on this Mac follows the redirect to `localhost:<port>`, and the
 * command waiting for it is on the host.
 */
describe("a sign-in's callback port, forwarded to the host", () => {
	let remoteHome: string;
	let log: string;

	beforeEach(async () => {
		remoteHome = await mkdtemp(join(tmpdir(), "devhub-forward-"));
		log = join(remoteHome, "ssh.log");
	});
	afterEach(async () => {
		await rm(remoteHome, { recursive: true, force: true });
	});

	function runtimeWith(forward: "bind" | "refuse" = "bind"): SshRuntime {
		return new SshRuntime({
			host: "build-box.example.com",
			controlDirectory: control,
			sshPath: join(bin, "ssh"),
			sshVersion: FAKE_SSH_VERSION,
			localEnvironment: {
				...FAKE_ENVIRONMENT,
				DEVHUB_FAKE_SSH_LOG: log,
				DEVHUB_FAKE_FORWARD: forward,
			},
			tmux: FAKE_TMUX,
		});
	}

	/** A port nothing on this Mac holds now. */
	async function freePort(): Promise<number> {
		const { createServer } = await import("node:net");
		return new Promise((resolve, reject) => {
			const server = createServer();
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const address = server.address();
				server.close(() =>
					resolve(typeof address === "object" && address ? address.port : 0),
				);
			});
		});
	}

	const muxLines = async (operation: string) =>
		(await readFile(log, "utf8"))
			.split("\n")
			.filter((line) => line.includes(`-O ${operation} -L`));

	it("is `-O forward -L localhost:<port>:localhost:<port>` on the host's master, and `-O cancel` of the same pair when closed", async () => {
		const port = await freePort();
		const pair = `localhost:${String(port)}:localhost:${String(port)}`;
		const forward = await runtimeWith().forwardLoopbackPort(port);
		expect(forward.to).toBe("build-box.example.com");
		const forwarded = await muxLines("forward");
		expect(forwarded).toHaveLength(1);
		expect(forwarded[0]).toContain(`-L ${pair} build-box.example.com`);
		// Cancelled first, by the same name, in case a master that outlived an
		// earlier DevHub still holds it.
		expect((await muxLines("cancel"))[0]).toContain(`-L ${pair}`);

		await forward.close();
		const cancelled = await muxLines("cancel");
		expect(cancelled).toHaveLength(2);
		expect(cancelled[1]).toContain(`-L ${pair} build-box.example.com`);
	});

	it("says why, in ssh's words, when the port cannot be bound here", async () => {
		const port = await freePort();
		await expect(
			runtimeWith("refuse").forwardLoopbackPort(port),
		).rejects.toThrow(
			`DevHub could not forward localhost:${String(port)} to build-box.example.com: channel_setup_fwd_listener_tcpip: cannot listen to port`,
		);
	});

	it("is nothing on this Mac, where the port already is the port", async () => {
		const { LocalRuntime } = await import("./local.js");
		const forward = await new LocalRuntime().forwardLoopbackPort(43117);
		expect(forward.to).toBeUndefined();
		await forward.close();
	});
});
