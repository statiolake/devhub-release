/**
 * Opening a host that Tailscale SSH holds for a check, against an ssh that is
 * not one (`fakeSsh.fixture.ts`, `DEVHUB_FAKE_TAILSCALE`).
 *
 * What is asserted is DevHub's half: one opening per host however many
 * commands asked, a prompt with the URL while the person signs in, no
 * deadline of DevHub's firing meanwhile, the prompt withdrawn once the
 * connection is there, and a sign-in that did not finish said — with its
 * reason — and not asked again until the person says so. OpenSSH's half
 * (the banner on stderr under `BatchMode`, the 45-second read timeout in
 * authentication that the `hold` options turn off) is asserted against the
 * real client where there is one.
 */

import { lacksOpenSsh, needs } from "../../model/needs.testKit.js";
import { FAKE_TMUX } from "./sshRuntime.testKit.js";
import type { MachineId } from "../../model/machineId.js";
import { spawn, spawnSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { identifyStartedBy, isRunning } from "../ownedProcess.testKit.js";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { failureText } from "../../model/failure.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, refusalSettled } from "../terminal/ports.js";
import { onRuntimeConnected } from "./connectivity.js";
import { signInPageToOpen } from "../shell/tailscaleSignInNotice.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import { standsOf } from "./machineStands.testKit.js";
import { SshRuntime } from "./ssh.js";
import { muxFallbackWarning } from "./muxSessions.js";
import { signInFailure, unreachableFailure } from "./sshFailures.js";
import { AUTHENTICATION_READ_SECONDS, sshOptionArgv } from "./sshOptions.js";
import { onTailscaleSignInChanged } from "./tailscaleCheck.js";
import { HostLink } from "../agent/conversation/hostLink.js";
import {
	HostLinkFailure,
	linkFailure,
} from "../agent/conversation/hostFailure.js";
import { errorFromWire, errorToWire } from "../agentEngine/protocol.js";

const HOST = "tailnet-box";

let bin: string;
let scratch: string;
let tailscale: string;
let control: string;
const stops: (() => void)[] = [];
const runtimes: SshRuntime[] = [];

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-fake-tailscale-ssh-"));
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	return () => rm(bin, { recursive: true, force: true });
});

beforeEach(async () => {
	scratch = await mkdtemp(join(tmpdir(), "devhub-tailscale-"));
	tailscale = join(scratch, "ts");
	await mkdir(tailscale);
	// A directory of its own: the fake master's marker lives there, and a
	// master left by another test would let this one through unchecked.
	control = join(makeSocketDir("tssh"), "c");
});

afterEach(async () => {
	for (const stop of stops.splice(0)) stop();
	for (const runtime of runtimes.splice(0)) await runtime.dispose();
	await rm(scratch, { recursive: true, force: true });
});

function heldRuntime(
	environment: Readonly<Record<string, string>> = {},
	openTimeoutMs?: number,
	former?: Promise<void>,
): SshRuntime {
	const runtime = new SshRuntime({
		...(openTimeoutMs === undefined ? {} : { openTimeoutMs }),
		former,
		host: HOST,
		controlDirectory: control,
		sshPath: join(bin, "ssh"),
		sshVersion: FAKE_SSH_VERSION,
		localEnvironment: {
			...process.env,
			SHELL: "/bin/sh",
			DEVHUB_FAKE_TAILSCALE: tailscale,
			DEVHUB_FAKE_SSH_LOG: join(scratch, "ssh.log"),
			...environment,
		},
		tmux: FAKE_TMUX,
	});
	runtimes.push(runtime);
	return runtime;
}

async function sshLog(): Promise<string[]> {
	return (await readFile(join(scratch, "ssh.log"), "utf8")).trim().split("\n");
}

/**
 * What each ssh of a log was: what its master was asked, `G`, or `other`.
 * Said in place of the lines, which hold the environment of each command.
 */
function kinds(log: readonly string[]): string[] {
	return log.map(
		(line) =>
			/ -O ([a-z]+) /u.exec(line)?.[1] ??
			(line.includes(" -G ") ? "G" : "other"),
	);
}

/** A command whose own deadline is far shorter than the sign-in it waits on. */
function echo(
	runtime: SshRuntime,
	word: string,
	cancel = new CancellationToken(),
) {
	return runtime.exec({
		argv: ["/bin/echo", word],
		deadline: OperationDeadline.in(500),
		cancel,
		limits: {
			stdoutBytes: 4096,
			stderrBytes: 4096,
			overflow: { kind: "truncate" },
		},
	});
}

/** Whether `path` is there yet. */
async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	);
}

/** A terminal the gate is asked about. */
const TERMINAL = {
	file: "/bin/sh",
	args: [],
	cwd: "/",
	cols: 80,
	rows: 24,
	pixelWidth: 0,
	pixelHeight: 0,
	env: {},
};

async function until(
	what: string,
	condition: () => boolean | Promise<boolean>,
): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`never: ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

async function prompts(): Promise<string[]> {
	const text = await readFile(join(tailscale, "prompts"), "utf8").catch(
		() => "",
	);
	return text.split("\n").filter((line) => line.length > 0);
}

/**
 * The fake ssh this test's host held, in the order they were held, each
 * with whether it is still running. By pid, not by `ps`: a listing's lines
 * are cut to the terminal's width, and under a loaded run it did not show
 * this test's processes at all.
 */
async function held(): Promise<
	{ readonly pid: number; readonly alive: boolean }[]
> {
	const text = await readFile(join(tailscale, "pids"), "utf8").catch(() => "");
	// Each written by the fake ssh once it ran: one that started after the
	// file was last written has the pid since, and is not this test's.
	const by = await stat(join(tailscale, "pids")).then(
		(file) => file.mtimeMs,
		() => 0,
	);
	return text
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => {
			const pid = Number(line);
			return { pid, alive: isRunning(identifyStartedBy(pid, by)) };
		});
}

function heard(): MachineId[] {
	const seen: MachineId[] = [];
	stops.push(onTailscaleSignInChanged((machine) => seen.push(machine)));
	return seen;
}

describe("the ssh that waits for a Tailscale sign-in", () => {
	it("has no read timeout, prints banners, and does not touch the master", () => {
		const options = sshOptionArgv(undefined, "hold").join(" ");
		expect(options).toContain("-o ServerAliveInterval=0");
		expect(options).not.toContain("ServerAliveCountMax");
		expect(options).not.toContain("ServerAliveInterval=15");
		expect(options).toContain("-o LogLevel=INFO");
		expect(options).toContain("-o ControlPath=none");
		expect(options).toContain("-o BatchMode=yes");
		// The master keeps its liveness check: it is the ssh that opens.
		const opening = sshOptionArgv("/tmp/devhub/ssh", "open").join(" ");
		expect(opening).toContain("-o ServerAliveInterval=15");
		expect(opening).toContain("-o LogLevel=INFO");
		expect(sshOptionArgv("/tmp/devhub/ssh").join(" ")).not.toContain(
			"LogLevel",
		);
	});

	it(
		"is what OpenSSH itself reads from those options",
		needs(lacksOpenSsh("ssh")),
		() => {
			const result = spawnSync(
				"ssh",
				["-G", ...sshOptionArgv(undefined, "hold"), "example.invalid"],
				{ encoding: "utf8" },
			);
			expect(result.stdout).toMatch(/^serveraliveinterval 0$/mu);
			expect(result.stdout).toMatch(/^loglevel INFO$/mu);
		},
	);
});

describe("what ssh said, where a link might be in it", () => {
	it("cuts it from a host DevHub could not reach, and from the mux fallback's log line", () => {
		const said =
			"# To authenticate, visit: https://login.tailscale.com/a/secret1\n";
		const failure = failureText(unreachableFailure(HOST, said));
		expect(failure).toContain("https://login.tailscale.com/…");
		expect(failure).not.toContain("secret1");
		const warning = muxFallbackWarning("ssh:box", `x\n${said}`);
		expect(warning).toContain("https://login.tailscale.com/…");
		expect(warning).not.toContain("secret1");
	});
});

describe("a host whose own banner names Tailscale", () => {
	it("is not taken for a check: one connection, no prompt", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime({
			DEVHUB_FAKE_BANNER:
				"# Managed via Tailscale. Unauthorized login prohibited, visit https://corp.example/policy",
		});
		const moved = heard();
		expect((await echo(runtime, "fine")).stdout.toString("utf8").trim()).toBe(
			"fine",
		);
		expect(moved).toEqual([]);
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		const log = await readFile(join(scratch, "ssh.log"), "utf8");
		// No ssh was killed for it, and none waited on it.
		expect(log).not.toContain("ServerAliveInterval=0");
	});
});

describe("a host Tailscale holds for a check", () => {
	it("prompts once with the URL, outwaits every deadline, and withdraws when approved", async () => {
		const runtime = heldRuntime();
		const moved = heard();
		const answer = echo(runtime, "through");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		const waiting = runtime.tailscaleSignIn();
		expect(waiting).toMatchObject({
			kind: "waiting",
			host: HOST,
			url: "https://login.tailscale.com/a/fake1",
		});
		expect(waiting?.kind === "waiting" ? waiting.said : "").toContain(
			"Tailscale SSH requires an additional check",
		);
		// A reading — `devhub --metrics`, a pasted issue — has the link cut
		// to its host: it is a one-time credential.
		const read = runtime.reading().tailscaleSignIn;
		expect(read).toMatchObject({
			kind: "waiting",
			url: "https://login.tailscale.com/…",
		});
		expect(JSON.stringify(read)).not.toContain("fake1");
		// The opener saw the check and gave way to the connection that can
		// wait; nothing else asked.
		expect(await prompts()).toEqual(["open", "hold"]);
		// Well past the command's own 500 ms: the sign-in is the person's.
		await new Promise((resolve) => setTimeout(resolve, 1_200));
		expect(runtime.tailscaleSignIn()?.kind).toBe("waiting");
		await writeFile(join(tailscale, "approved"), "");
		const result = await answer;
		expect(result.stdout.toString("utf8").trim()).toBe("through");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		expect(runtime.reading().connected).toBe(true);
		// Approved for the check period: the master opened without a prompt.
		expect(await prompts()).toEqual(["open", "hold"]);
		expect(moved).toContain(runtime.id);
		const log = await readFile(join(scratch, "ssh.log"), "utf8");
		expect(log).toMatch(
			/ServerAliveInterval=0 .*ControlPath=none|ControlPath=none .*ServerAliveInterval=0/u,
		);
	});

	it("says loudly that Tailscale gave up, and does not ask again by itself", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "denied"), "");
		const failure = await answer;
		expect(failureText(failure)).toContain(HOST);
		expect(failureText(failure)).toContain(
			"tailscale: failed to fetch next SSH action",
		);
		expect(runtime.tailscaleSignIn()).toEqual({
			kind: "failed",
			host: HOST,
			reason: "tailscale: failed to fetch next SSH action",
		});
		expect(runtime.reading().connected).toBe(false);
		// The next round is refused at once, with the same reason, and no
		// new prompt: asking again would be a new URL every few seconds.
		const before = await prompts();
		const again = await echo(runtime, "still").catch((error: unknown) => error);
		expect(failureText(again)).toContain("failed to fetch next SSH action");
		expect(await prompts()).toEqual(before);
		// Until the person says so.
		await rm(join(tailscale, "denied"));
		void runtime.retryTailscaleSignIn();
		await until(
			"a fresh prompt",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "approved"), "");
		await until("connected", () => runtime.reading().connected);
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		expect((await echo(runtime, "now")).stdout.toString("utf8").trim()).toBe(
			"now",
		);
	});

	it("is told as it stands: waiting, not finished, begun again and through", async () => {
		const runtime = heldRuntime();
		const { told, stop } = standsOf(runtime);
		stops.push(stop);
		const kind = (of: string) => () => runtime.tailscaleSignIn()?.kind === of;
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until("the prompt is up", kind("waiting"));
		await writeFile(join(tailscale, "denied"), "");
		await answer;
		await rm(join(tailscale, "denied"));
		const again = runtime.retryTailscaleSignIn();
		await until("a fresh prompt", kind("waiting"));
		await writeFile(join(tailscale, "approved"), "");
		await again;
		expect(told).toEqual([
			"signing in: waiting",
			"sign_in",
			"signing in: failed",
			"signing in: over",
			"connecting",
			"signing in: waiting",
			"sign_in",
			"signing in: over",
			"connecting",
			"answers",
			"connected",
		]);
	});

	it("does not latch a Sign In Again the network failed: the host is not answering", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		runtime.cancelTailscaleSignIn();
		await answer;
		await writeFile(join(tailscale, "down"), "");
		const warned: string[] = [];
		const spy = vi
			.spyOn(console, "warn")
			.mockImplementation((line: unknown) => warned.push(String(line)));
		try {
			// The press is answered by its own failure, there being no latch
			// and no notice left to answer it.
			const pressed = await runtime
				.retryTailscaleSignIn()
				.catch((error: unknown) => error);
			expect(failureText(pressed)).toContain("に到達できません");
			expect(
				warned.some((line) => line.includes("Sign In Again could not reach")),
			).toBe(true);
		} finally {
			spy.mockRestore();
		}
		// No sign-in stands, so nothing keeps the machine's own condition
		// down: the next command is a host that does not answer, said as one
		// and asked again rather than refused with a latch.
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		expect(runtime.reading().connected).toBe(false);
		const next = await echo(runtime, "next").catch((error: unknown) => error);
		expect(failureText(next)).toContain("に到達できません");
		expect(failureText(next)).toContain("Connection refused");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		// Back up, and the next command goes through: nothing was latched.
		await rm(join(tailscale, "down"));
		await writeFile(join(tailscale, "approved"), "");
		expect((await echo(runtime, "up")).stdout.toString("utf8").trim()).toBe(
			"up",
		);
	});

	it("is cancelled by the person, and says so", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		runtime.cancelTailscaleSignIn();
		expect(failureText(await answer)).toContain("cancelled");
		expect(runtime.tailscaleSignIn()).toEqual({
			kind: "failed",
			host: HOST,
			reason: "cancelled",
		});
	});

	it("is cancelled by the person at the second check too, and on the way out", async () => {
		// A rule that checks every connection: the hold is approved, and the
		// connection after it — DevHub's own — is held again, with a link of
		// its own and the same Cancel.
		await writeFile(join(tailscale, "always"), "");
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until("the hold", async () => (await prompts()).includes("hold"));
		await writeFile(join(tailscale, "approve"), "");
		await until(
			"the second check",
			() =>
				(runtime.tailscaleSignIn() as { url?: string } | undefined)?.url ===
				"https://login.tailscale.com/a/fake2",
		);
		expect(await prompts()).toEqual(["open", "hold", "open"]);
		// ssh's own read timeout bounds this one, and the prompt says so.
		expect(runtime.tailscaleSignIn()).toMatchObject({
			withinSeconds: AUTHENTICATION_READ_SECONDS,
		});
		runtime.cancelTailscaleSignIn();
		expect(failureText(await answer)).toContain("cancelled");
		expect(runtime.tailscaleSignIn()).toEqual({
			kind: "failed",
			host: HOST,
			reason: "cancelled",
		});
		// Nothing of it is left waiting on Tailscale.
		await until("no held ssh", async () =>
			(await held()).every((each) => !each.alive),
		);
	});

	it("does not call a sign-in that went through unfinished, when the connection is lost after", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "lost-after"), "");
		await writeFile(join(tailscale, "approved"), "");
		const failure = await answer;
		expect(failureText(failure)).toContain("Connection closed by");
		expect(failureText(failure)).not.toContain(
			"サインインが完了しませんでした",
		);
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	it("gives the connection after an accept a budget of its own", async () => {
		const runtime = heldRuntime({}, 1500);
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		// Waited on far past the budget: that wait is the person's.
		await new Promise((resolve) => setTimeout(resolve, 2000));
		expect(runtime.tailscaleSignIn()?.kind).toBe("waiting");
		await writeFile(join(tailscale, "stall-after"), "");
		await writeFile(join(tailscale, "approved"), "");
		const started = Date.now();
		const failure = await answer;
		// Signed in, then silence: the connect budget, not Tailscale's hour.
		expect(Date.now() - started).toBeLessThan(8000);
		expect(failureText(failure)).toContain("did not connect within");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	it("says the budget, not a hold, when a check passed at once and then nothing came", async () => {
		await writeFile(join(tailscale, "passed-stall"), "");
		const runtime = heldRuntime({}, 1000);
		const failure = await echo(runtime, "never").catch(
			(error: unknown) => error,
		);
		expect(failureText(failure)).toContain("did not connect within");
		// Never held for: the check was passed in the same breath.
		const log = await readFile(join(scratch, "ssh.log"), "utf8");
		expect(log).not.toContain("ServerAliveInterval=0");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	it("lets an opening go as DevHub quits, latching nothing, and leaves the master", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await runtime.letGo("quitting");
		// Why, as it is: a Workspace is still on it.
		expect(failureText(await answer)).toContain(
			`let go of ${HOST}: DevHub is quitting`,
		);
		// Not the person's Cancel: nothing to sign in again from.
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		await until("no held ssh", async () =>
			(await held()).every((each) => !each.alive),
		);
		// With nothing in flight, it is nothing — and says nothing.
		const warned: string[] = [];
		const spy = vi
			.spyOn(console, "warn")
			.mockImplementation((line: unknown) => warned.push(String(line)));
		try {
			await runtime.letGo("quitting");
		} finally {
			spy.mockRestore();
		}
		expect(warned).toEqual([]);
		// And for good: whoever asks after it opens no other.
		const log = await sshLog();
		expect(
			failureText(
				await echo(runtime, "never").catch((error: unknown) => error),
			),
		).toContain("DevHub is quitting");
		expect(await sshLog()).toEqual(log);
		expect(kinds(log)).not.toContain("exit");
	});

	it("says nothing of a Sign In Again whose opening was let go of", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		runtime.cancelTailscaleSignIn();
		await answer;
		const pressed = runtime.retryTailscaleSignIn();
		await until(
			"the prompt is up again",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		// DevHub quits while the second prompt waits.
		await runtime.letGo("quitting");
		await expect(pressed).resolves.toBeUndefined();
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	for (const [how, file, said] of [
		["a rule's reject, in its own words", "reject", "on-call rotation only"],
		[
			"a connection the server closed without a word",
			"vanish",
			"Connection closed by",
		],
	] as const) {
		it(`latches ${how}, and does not ask again by itself`, async () => {
			const runtime = heldRuntime();
			const answer = echo(runtime, "never").catch((error: unknown) => error);
			await until(
				"the prompt is up",
				() => runtime.tailscaleSignIn()?.kind === "waiting",
			);
			await writeFile(join(tailscale, file), "");
			const failure = await answer;
			expect(failureText(failure)).toContain("サインインが完了しませんでした");
			expect(failureText(failure)).toContain(said);
			expect(runtime.tailscaleSignIn()?.kind).toBe("failed");
			const before = await prompts();
			await echo(runtime, "still").catch(() => undefined);
			expect(await prompts()).toEqual(before);
		});
	}

	it("latches a second check left past ssh's read time-out, and says why", async () => {
		await writeFile(join(tailscale, "always"), "");
		// OpenSSH's 45 s, in one second.
		const runtime = heldRuntime({ DEVHUB_FAKE_READ_TIMEOUT: "1" });
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until("the hold", async () => (await prompts()).includes("hold"));
		await writeFile(join(tailscale, "approve"), "");
		const failure = await answer;
		expect(failureText(failure)).toContain("サインインが完了しませんでした");
		const latched = runtime.tailscaleSignIn();
		expect(latched?.kind).toBe("failed");
		expect(latched?.kind === "failed" ? latched.reason : "").toMatch(
			/Tailscale asked again.*checks every connection.*45 s/u,
		);
		// Latched: the next command does not ask again by itself.
		const before = await prompts();
		await echo(runtime, "still").catch(() => undefined);
		expect(await prompts()).toEqual(before);
	});

	it("follows a link Tailscale sends again on the waiting connection", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "again");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "reissue"), "");
		await until(
			"the new link",
			() =>
				(runtime.tailscaleSignIn() as { url?: string } | undefined)?.url ===
				"https://login.tailscale.com/a/fake1-again",
		);
		await writeFile(join(tailscale, "approved"), "");
		expect((await answer).stdout.toString("utf8").trim()).toBe("again");
	});

	it("keeps a Cancel latched while the cancelled ssh is still talking", async () => {
		// The held ssh says its check again and again; what it said after
		// the Cancel settled must not put the prompt back up.
		await writeFile(join(tailscale, "chatty"), "");
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		runtime.cancelTailscaleSignIn();
		expect(failureText(await answer)).toContain("cancelled");
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(runtime.tailscaleSignIn()).toEqual({
			kind: "failed",
			host: HOST,
			reason: "cancelled",
		});
	});

	it("reads why a wait ended from the end of what ssh said, past its first 8 KiB", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "noise"), "");
		await until(
			"the noise",
			async () =>
				!(await readFile(join(tailscale, "noise")).then(
					() => true,
					() => false,
				)),
		);
		await writeFile(join(tailscale, "drop"), "");
		const failure = await answer;
		// The network went: not latched, though "Broken pipe" came after
		// 20 KiB of chatter.
		expect(failureText(failure)).toContain(`${HOST} に到達できません`);
		expect(failureText(failure)).toContain("Broken pipe");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	it("says a rule's reject that came after 20 KiB of chatter", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "noise"), "");
		await until(
			"the noise",
			async () =>
				!(await readFile(join(tailscale, "noise")).then(
					() => true,
					() => false,
				)),
		);
		await writeFile(join(tailscale, "reject"), "");
		const failure = await answer;
		expect(failureText(failure)).toContain("on-call rotation only");
		expect(runtime.tailscaleSignIn()?.kind).toBe("failed");
	});

	it("opens the whole link, not the reading's", async () => {
		const runtime = heldRuntime();
		void echo(runtime, "never").catch(() => undefined);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		expect(signInPageToOpen(runtime)).toBe(
			"https://login.tailscale.com/a/fake1",
		);
		runtime.cancelTailscaleSignIn();
	});

	it("does not latch a second check that the network ended", async () => {
		await writeFile(join(tailscale, "always"), "");
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until("the hold", async () => (await prompts()).includes("hold"));
		await writeFile(join(tailscale, "approve"), "");
		await until("the second check", async () => (await prompts()).length === 3);
		await writeFile(join(tailscale, "drop"), "");
		const failure = await answer;
		expect(failureText(failure)).toContain(`${HOST} に到達できません`);
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	it("does not latch a wait that the network ended, and asks again next time", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "drop"), "");
		const failure = await answer;
		// Said as what it is: a host DevHub could not reach.
		expect(failureText(failure)).toContain(`${HOST} に到達できません`);
		expect(failureText(failure)).not.toContain("sign-in");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		// And not held against the next command: it opens again, and is asked.
		await rm(join(tailscale, "drop"));
		const again = echo(runtime, "again");
		await until(
			"a fresh prompt",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "approved"), "");
		expect((await again).stdout.toString("utf8").trim()).toBe("again");
	});

	it("starts again after the Mac slept, and its waiters go with the new opening", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "awake");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		runtime.resumed();
		// A fresh opening, asked afresh: a new link, nothing latched.
		await until(
			"the new prompt",
			() =>
				(runtime.tailscaleSignIn() as { url?: string } | undefined)?.url ===
				"https://login.tailscale.com/a/fake3",
		);
		expect(await prompts()).toEqual(["open", "hold", "open", "hold"]);
		// The hold let go of is gone; the new one is waiting.
		await until("the old hold gone", async () => {
			const holds = await held();
			return holds.length === 4 && !holds[1]?.alive && holds[3]?.alive === true;
		});
		await writeFile(join(tailscale, "approved"), "");
		expect((await answer).stdout.toString("utf8").trim()).toBe("awake");
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	}, 20_000);

	it("follows a link Tailscale sends again, and takes the prompt down when signed in", async () => {
		const runtime = heldRuntime({ DEVHUB_FAKE_AFTER_APPROVAL: "1" });
		const answer = echo(runtime, "signed");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "reissue"), "");
		await until(
			"the new link",
			() =>
				(runtime.tailscaleSignIn() as { url?: string } | undefined)?.url ===
				"https://login.tailscale.com/a/fake1-again",
		);
		let answered = false;
		void answer.then(() => {
			answered = true;
		});
		await writeFile(join(tailscale, "approved"), "");
		// Down as soon as Tailscale says so, before the connection is through.
		await until(
			"the prompt is down",
			() => runtime.tailscaleSignIn() === undefined,
		);
		expect(answered).toBe(false);
		expect((await answer).stdout.toString("utf8").trim()).toBe("signed");
	});

	it("lets a waiting command go when its own caller does", async () => {
		const runtime = heldRuntime();
		const cancel = new CancellationToken();
		const answer = echo(runtime, "never", cancel).catch(
			(error: unknown) => error,
		);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		cancel.cancel();
		expect(failureText(await answer)).toMatch(/cancel/iu);
		// The host's sign-in is not the one command's to end.
		expect(runtime.tailscaleSignIn()?.kind).toBe("waiting");
	});

	it("gives two Workspaces on one host one prompt, and both their answers", async () => {
		// `runtimeFor` keeps one runtime per host, so two Workspaces there
		// are two callers of one runtime: their first commands at startup.
		const runtime = heldRuntime();
		const one = echo(runtime, "one");
		const two = echo(runtime, "two");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "approved"), "");
		const [first, second] = await Promise.all([one, two]);
		expect(first.stdout.toString("utf8").trim()).toBe("one");
		expect(second.stdout.toString("utf8").trim()).toBe("two");
		expect(await prompts()).toEqual(["open", "hold"]);
	});

	it("finds a master lost while connected before anything goes there: one prompt for all", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "first");
		expect(runtime.reading().connected).toBe(true);
		// The check period ran out and the master went with it.
		await rm(join(tailscale, "approved"));
		await rm(join(control, "fake-master"));
		await rm(join(tailscale, "prompts"), { force: true });
		const all = ["a", "b", "c"].map((word) => echo(runtime, word));
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		// One opening — not one check per command in flight.
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "approved"), "");
		const answers = await Promise.all(all);
		expect(answers.map((each) => each.stdout.toString("utf8").trim())).toEqual([
			"a",
			"b",
			"c",
		]);
		expect(await prompts()).toEqual(["open", "hold"]);
	});

	it("opens quietly for DevHub's own errand: a check is let go of, unasked", async () => {
		const runtime = heldRuntime();
		expect(await runtime.openQuietly()).toBe(false);
		// Nothing in front of the person, nothing latched, nothing held.
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		expect(await prompts()).toEqual(["open"]);
		expect(runtime.reading().connected).toBe(false);
		// Somebody's own command asks as it always does.
		const answer = echo(runtime, "mine");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "approved"), "");
		expect((await answer).stdout.toString("utf8").trim()).toBe("mine");
		// A host that is open is open quietly too.
		expect(await runtime.openQuietly()).toBe(true);
	});

	it("asks once when somebody joins a quiet opening: one wait, not two", async () => {
		const runtime = heldRuntime();
		const quietly = runtime.openQuietly();
		const answer = echo(runtime, "mine");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "approved"), "");
		expect((await answer).stdout.toString("utf8").trim()).toBe("mine");
		expect(await quietly).toBe(true);
		expect(await prompts()).toEqual(["open", "hold"]);
	});

	it("does not open quietly over a sign-in somebody is waiting on", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "mine").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		expect(await runtime.openQuietly()).toBe(false);
		expect(runtime.tailscaleSignIn()?.kind).toBe("waiting");
		await writeFile(join(tailscale, "approved"), "");
		await answer;
	});

	it("opens quietly a host whose master is up", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const first = heldRuntime();
		await echo(first, "first");
		await rm(join(tailscale, "approved"));
		await rm(join(tailscale, "prompts"), { force: true });
		// A second DevHub start: the master left behind by the first is up.
		const runtime = heldRuntime();
		expect(await runtime.openQuietly()).toBe(true);
		expect(await prompts()).toEqual([]);
	});

	it("does not take a socket that was never there for a master lost", async () => {
		await writeFile(join(tailscale, "approved"), "");
		// \`ssh -G\` names a path the connection never makes: a %C left as it is.
		const runtime = heldRuntime({
			DEVHUB_FAKE_CONTROLPATH: join(control, "%C"),
		});
		const warned: string[] = [];
		const spy = vi
			.spyOn(console, "warn")
			.mockImplementation((line: unknown) => warned.push(String(line)));
		try {
			for (const word of ["one", "two", "three"]) {
				expect((await echo(runtime, word)).stdout.toString("utf8").trim()).toBe(
					word,
				);
				expect(runtime.reading().connected).toBe(true);
			}
		} finally {
			spy.mockRestore();
		}
		// Never taken for a master gone, so never opened again.
		expect(warned.filter((line) => line.includes("master is gone"))).toEqual(
			[],
		);
	});

	it("does not open a terminal around the gate: it waits for the host, or says the latch", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "first");
		await rm(join(tailscale, "approved"));
		await rm(join(control, "fake-master"));
		await rm(join(tailscale, "prompts"), { force: true });
		const terminal = {
			file: "/bin/sh",
			args: [],
			cwd: "/",
			cols: 80,
			rows: 24,
			pixelWidth: 0,
			pixelHeight: 0,
			env: {},
		};
		expect(() => runtime.ptyPlan(terminal)).toThrow(/に接続中です/u);
		// What it asked for instead: the host opened, by the gate.
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "denied"), "");
		await until("latched", () => runtime.tailscaleSignIn()?.kind === "failed");
		expect(() => runtime.ptyPlan(terminal)).toThrow(
			/failed to fetch next SSH action/u,
		);
		expect(await prompts()).toEqual(["open", "hold"]);
	});

	it("lets no terminal through while the first master waits on its sign-in", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "first");
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		// No socket has been seen yet: that is no master, not a master that
		// is not known to be gone. What the terminal says is the sign-in it
		// waits on, which is what the person can act on.
		expect(() => runtime.ptyPlan(TERMINAL)).toThrow(
			/tailnet-box は Tailscale のサインイン待ちです/u,
		);
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "approved"), "");
		await answer;
		expect(() => runtime.ptyPlan(TERMINAL)).not.toThrow();
		expect(await prompts()).toEqual(["open", "hold"]);
	});

	it("lets no second terminal through after the master was lost: one prompt for all", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "first");
		await rm(join(tailscale, "approved"));
		await rm(join(control, "fake-master"));
		await rm(join(tailscale, "prompts"), { force: true });
		expect(() => runtime.ptyPlan(TERMINAL)).toThrow(/に接続中です/u);
		// The second pane comes before the opening has a socket to show.
		expect(() => runtime.ptyPlan(TERMINAL)).toThrow(/に接続中です/u);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		expect(() => runtime.ptyPlan(TERMINAL)).toThrow(
			/Tailscale のサインイン待ちです/u,
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "approved"), "");
		await until("connected", () => runtime.reading().connected);
		expect(() => runtime.ptyPlan(TERMINAL)).not.toThrow();
		expect(await prompts()).toEqual(["open", "hold"]);
	});

	it("asks a refused terminal again when the opening ends on a master already up", async () => {
		await writeFile(join(tailscale, "approved"), "");
		await echo(heldRuntime(), "first");
		// A second start: the master is up, and this runtime has not looked.
		const runtime = heldRuntime();
		const heard: MachineId[] = [];
		stops.push(onRuntimeConnected((machine) => heard.push(machine)));
		let refused: unknown;
		try {
			runtime.ptyPlan(TERMINAL);
		} catch (error: unknown) {
			refused = error;
		}
		const settled = refusalSettled(refused);
		expect(settled).toBeDefined();
		await settled;
		// The opening found the master and ended without saying connected:
		// only its settling can tell the terminal to try again.
		expect(heard).toEqual([]);
		// And the gate lets it through now: what refuses it is the login
		// environment, which this test never reads.
		expect(() => runtime.ptyPlan(TERMINAL)).toThrow(/login environment/u);
	});

	it("asks a refused terminal again when the opening ends, though a command read the host connected first", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "first");
		// A command under way on the master as it goes, held until released
		// (or 10 s, or the scratch directory gone: no loop outlives the test).
		const started = join(scratch, "slow-started");
		const go = join(scratch, "slow-go");
		const slow = runtime.exec({
			argv: [
				"/bin/sh",
				"-c",
				`: > '${started}'; n=0; while [ ! -f '${go}' ] && [ -d '${scratch}' ] && [ "$n" -lt 500 ]; do n=$((n + 1)); sleep 0.02; done; [ -f '${go}' ] || exit 1; echo slow`,
			],
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		await until("the command is under way", () => exists(started));
		await rm(join(control, "fake-master"));
		await writeFile(join(tailscale, "hold-open"), "");
		// The next command finds the master gone and opens the host; the
		// opening is held until released.
		const next = echo(runtime, "next").catch((error: unknown) => error);
		await until("the opening is under way", () =>
			exists(join(tailscale, "open-waiting")),
		);
		// The command under way comes back, and reads the host connected
		// while the opening still runs.
		await writeFile(go, "");
		expect((await slow).stdout.toString("utf8").trim()).toBe("slow");
		expect(runtime.reading().connected).toBe(true);
		let refused: unknown;
		try {
			runtime.ptyPlan(TERMINAL);
		} catch (error: unknown) {
			refused = error;
		}
		const settled = refusalSettled(refused);
		expect(settled).toBeDefined();
		let done = false;
		void settled?.then(() => {
			done = true;
		});
		// Long enough for a gate the connected runtime lets straight through
		// (a directory and a cached answer) to have settled; the opening is
		// held, so a settling that waits for it cannot have.
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(done).toBe(false);
		await writeFile(join(tailscale, "open-released"), "");
		await settled;
		await next;
		// Through the gate; the login environment was read by the first echo.
		expect(() => runtime.ptyPlan(TERMINAL)).not.toThrow();
	});

	it("asks a refused terminal again when the opening fails", async () => {
		await writeFile(join(tailscale, "down"), "");
		const runtime = heldRuntime();
		let refused: unknown;
		try {
			runtime.ptyPlan(TERMINAL);
		} catch (error: unknown) {
			refused = error;
		}
		const settled = refusalSettled(refused);
		expect(settled).toBeDefined();
		await settled;
		expect(runtime.reading().connected).toBe(false);
	});

	it("does not wait on a check for a command the master had no room for", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "first");
		await writeFile(join(tailscale, "crowded"), "crowded");
		await rm(join(tailscale, "approved"));
		await rm(join(tailscale, "prompts"), { force: true });
		const crowded = await runtime
			.exec({
				argv: ["/bin/echo", "crowded"],
				deadline: OperationDeadline.in(10_000),
				cancel: new CancellationToken(),
				limits: {
					stdoutBytes: 4096,
					stderrBytes: 4096,
					overflow: { kind: "truncate" },
				},
			})
			.catch((error: unknown) => error);
		expect(failureText(crowded)).toContain("もうコマンドを追加する余地がなく");
		// Let go of at once: no notice for it, and the master still the way in.
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		expect(runtime.reading().connected).toBe(true);
		expect((await echo(runtime, "next")).stdout.toString("utf8").trim()).toBe(
			"next",
		);
	});

	it("does not read a crowded command's own output as a check", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "first");
		await writeFile(join(tailscale, "crowded"), "docs");
		// Within the check period, so its own connection goes straight
		// through; what it prints is the docs' quoted banner, on stdout.
		const quoted =
			"# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/docs";
		const result = await runtime.exec({
			argv: ["/usr/bin/printf", "%s\\n", quoted, "docs"],
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: { kind: "truncate" },
			},
		});
		expect(result.stdout.toString("utf8")).toContain(
			"login.tailscale.com/a/docs",
		);
		expect(runtime.tailscaleSignIn()).toBeUndefined();
	});

	it("lets the machine go with a sign-in pending, and the prompt with it", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await runtime.dispose();
		expect(runtime.tailscaleSignIn()).toBeUndefined();
		expect(failureText(await answer)).toContain(`let go of ${HOST}`);
	});
});

/**
 * A machine DevHub let go of (`dispose`): whatever was under way ends with
 * it, and nothing connects to it again.
 */
describe("a machine let go of", () => {
	/** What `work` failed with, as text; and it did fail. */
	async function refusal(work: Promise<unknown>): Promise<string> {
		return work.then(
			() => {
				throw new Error("it was answered");
			},
			(failure: unknown) => failureText(failure),
		);
	}

	/** The last of a machine: its master told to exit, and seen to be gone. */
	const LAST = ["exit", "check"];

	const LET_GO = `let go of ${HOST}`;

	it("ends what waited on its opening, and is the last ssh's to leave", async () => {
		const runtime = heldRuntime();
		// The first command, and with it what the machine says of itself, wait
		// on the sign-in: so do the others, each its own way.
		const waiting = [
			echo(runtime, "never"),
			runtime.home(),
			runtime.reach(),
			runtime.spawnStream({
				argv: ["/bin/echo", "never"],
				env: {},
				cancel: new CancellationToken(),
			}).ended,
		].map((one) => refusal(one));
		await until("an ssh is held for the sign-in", async () =>
			(await held()).some((each) => each.alive),
		);

		const gone = runtime.dispose();
		// A second letting go is the first.
		await Promise.all([gone, runtime.dispose()]);

		for (const said of await Promise.all(waiting))
			expect(said).toContain(LET_GO);
		await until("no held ssh", async () =>
			(await held()).every((each) => !each.alive),
		);
		const log = await sshLog();
		expect(kinds(log).slice(-2)).toEqual(LAST);
		expect(kinds(log).filter((kind) => kind === "exit")).toHaveLength(1);
	});

	it("is not connected to by whoever asks it again", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "up");
		await runtime.dispose();
		const log = await sshLog();
		expect(kinds(log).slice(-2)).toEqual(LAST);
		expect(runtime.reading().connected).toBe(false);

		for (const asked of [
			echo(runtime, "never"),
			runtime.home(),
			runtime.environment(),
			runtime.reach(),
			runtime.forwardLoopbackPort(4242),
			runtime.commandLaunch(["/bin/cat"]),
			runtime.spawnStream({
				argv: ["/bin/cat"],
				env: {},
				cancel: new CancellationToken(),
			}).ended,
		])
			expect(await refusal(asked)).toContain(LET_GO);
		expect(() => runtime.ptyPlan(TERMINAL)).toThrow(LET_GO);
		expect(await runtime.openQuietly()).toBe(false);
		// This computer waking is no reason either.
		runtime.resumed();
		await runtime.dispose();
		expect(await sshLog()).toEqual(log);
		expect(runtime.silence()).toBeUndefined();
	});

	it("is not asked whether it answers, after a command that had no answer", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		await echo(runtime, "up");
		// A command past its deadline has the machine asked, by nobody's call.
		const failure = await runtime
			.exec({
				argv: ["/bin/sleep", "30"],
				deadline: OperationDeadline.in(100),
				cancel: new CancellationToken(),
				limits: {
					stdoutBytes: 4096,
					stderrBytes: 4096,
					overflow: { kind: "truncate" },
				},
			})
			.catch((error: unknown) => error);
		expect(failure).toMatchObject({ code: "timed_out" });
		await runtime.dispose();
		const log = await sshLog();
		expect(kinds(log).slice(-2)).toEqual(LAST);
		expect(runtime.silence()).toBeUndefined();
		expect(await refusal(echo(runtime, "never"))).toContain(LET_GO);
		expect(await sshLog()).toEqual(log);
	});

	it("is connected to by the host's next runtime once its master is gone", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const former = heldRuntime({ DEVHUB_FAKE_EXIT_AFTER: "0.2" });
		await echo(former, "up");
		// Closed and opened again at once: the next one is asked while the
		// former is still being let go of, and both have one control socket.
		const next = heldRuntime({}, undefined, former.dispose());
		const answer = await echo(next, "again");
		expect(answer.stdout.toString("utf8")).toBe("again\n");

		const asked = kinds(await sshLog());
		const after = asked.slice(asked.indexOf("exit") + 1);
		// Until the former has seen its master gone, nothing of the next one's,
		// whose first is `-G`; and its own master nobody tells to exit.
		expect(after.find((kind) => kind !== "check")).toBe("G");
		expect(after).not.toContain("exit");
		expect(next.reading().connected).toBe(true);
		expect(await exists(join(control, "fake-master"))).toBe(true);
	});

	for (const [how, exits, title, ends] of [
		["does not go", "never", "the master", true],
		["does not answer", "mute", "the master", true],
		// Its pid was given to another process: that one is let be.
		["cannot be told by its pid", "never", "another process", false],
	] as const) {
		it(`does not hold its host's next runtime up when its master ${how}`, async () => {
			await writeFile(join(tailscale, "approved"), "");
			const marker = join(control, "fake-master");
			// Told by what it was started with, as a master is by its title.
			const master = spawn(
				process.execPath,
				[
					"-e",
					"setInterval(() => undefined, 1000)",
					title === "the master" ? `ssh: ${control}/0123abcd [mux]` : title,
				],
				{ stdio: "ignore" },
			);
			stops.push(() => master.kill("SIGKILL"));
			const ended = new Promise((resolve) => master.once("exit", resolve));
			await mkdir(control, { recursive: true });
			await writeFile(marker, String(master.pid));
			const warned = vi
				.spyOn(console, "warn")
				.mockImplementation(() => undefined);
			try {
				const former = heldRuntime({ DEVHUB_FAKE_EXIT_AFTER: exits });
				await echo(former, "up");
				await until(
					"its process is known",
					() => former.reading().masterPid === master.pid,
				);

				const next = heldRuntime({}, undefined, former.dispose());
				const answer = await echo(next, "again");
				expect(answer.stdout.toString("utf8")).toBe("again\n");
				// On a master of its own.
				expect(await readFile(marker, "utf8")).not.toBe(String(master.pid));

				expect(former.reading().lastFailure).toContain(
					ends ? "DevHub ended its process" : "left to end by itself",
				);
				if (ends) await ended;
				else expect(master.exitCode ?? master.signalCode).toBeNull();
			} finally {
				warned.mockRestore();
			}
		});
	}

	it("ends a stream that runs on it, which says why", async () => {
		await writeFile(join(tailscale, "approved"), "");
		const runtime = heldRuntime();
		const stream = runtime.spawnStream({
			argv: ["/bin/sh", "-c", "echo up; exec sleep 30"],
			env: {},
			cancel: new CancellationToken(),
		});
		const said = stream.stdout[Symbol.asyncIterator]();
		expect(String((await said.next()).value)).toBe("up\n");
		await runtime.dispose();
		expect(await refusal(stream.ended)).toContain(LET_GO);
	});
});

/**
 * A GUI Agent's link to its host (`hostLink.ts`) over this machine: what it
 * makes of the machine's failures is what this runtime throws, not a code a
 * test throws by hand — and the same across the conversation engine's wire.
 */
describe("an Agent's host link over a Tailscale SSH machine", () => {
	/** `failure`, as the conversation engine gets it from main. */
	function crossed(failure: unknown): Error {
		return errorFromWire(errorToWire(failure));
	}

	async function failureOf(work: Promise<unknown>): Promise<unknown> {
		return work.then(
			() => {
				throw new Error("it did not fail");
			},
			(error: unknown) => error,
		);
	}

	async function streamFailureOf(link: HostLink): Promise<unknown> {
		const cancel = new CancellationToken();
		try {
			for await (const _line of link.lines(0, cancel)) {
				// Nothing is there to read: the machine refuses it first.
			}
		} catch (error: unknown) {
			return error;
		} finally {
			cancel.cancel();
		}
		throw new Error("the stream did not fail");
	}

	it("takes a host the machine cannot reach for the link lost, read and stream alike", async () => {
		const runtime = heldRuntime();
		await writeFile(join(tailscale, "down"), "");
		const link = new HostLink(runtime, join(scratch, "state"));
		const read = await failureOf(link.lastActivity());
		expect(read).toBeInstanceOf(HostLinkFailure);
		expect((read as HostLinkFailure).code).toBe("read_failed");
		expect((read as HostLinkFailure).message).toContain("に到達できません");
		const stream = await streamFailureOf(link);
		expect(stream).toBeInstanceOf(HostLinkFailure);
		expect((stream as HostLinkFailure).code).toBe("stream_lost");
		// In the conversation engine, the same failure come across from main.
		const unreachable = crossed(
			unreachableFailure(HOST, "ssh: connect to host: Connection refused\n"),
		);
		const there = linkFailure(unreachable, "read_failed", "a read");
		expect(there).toBeInstanceOf(HostLinkFailure);
		expect((there as HostLinkFailure).code).toBe("read_failed");
	});

	it("says a sign-in that did not finish, with its reason, and reads the host once it goes through", async () => {
		const runtime = heldRuntime();
		const answer = echo(runtime, "never").catch((error: unknown) => error);
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "denied"), "");
		await answer;
		expect(runtime.tailscaleSignIn()?.kind).toBe("failed");
		const link = new HostLink(runtime, join(scratch, "state"));
		const read = await failureOf(link.lastActivity());
		expect(read).toBeInstanceOf(HostLinkFailure);
		expect((read as HostLinkFailure).code).toBe("sign_in_failed");
		expect((read as HostLinkFailure).message).toContain(
			"failed to fetch next SSH action",
		);
		const stream = await streamFailureOf(link);
		expect(stream).toBeInstanceOf(HostLinkFailure);
		expect((stream as HostLinkFailure).code).toBe("sign_in_failed");
		// The same, come across the conversation engine's wire.
		const there = linkFailure(
			crossed(signInFailure(HOST, "failed to fetch next SSH action")),
			"read_failed",
			"a read",
		);
		expect((there as HostLinkFailure).code).toBe("sign_in_failed");
		// No new prompt for any of it: the latch answers at once.
		const before = await prompts();
		await failureOf(link.lastActivity());
		expect(await prompts()).toEqual(before);
		// Signed in again: the link reads the host.
		await rm(join(tailscale, "denied"));
		void runtime.retryTailscaleSignIn();
		await until(
			"a fresh prompt",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		await writeFile(join(tailscale, "approved"), "");
		await until("connected", () => runtime.reading().connected);
		expect(await link.lastActivity()).toBeUndefined();
	});

	it("makes a quiet opening the person's when a lost link follows its host again", async () => {
		// A round following a lost link again is somebody waiting on the host
		// (a live Agent), as a person's own command is: it joins DevHub's own
		// quiet opening, which then asks for the sign-in — once.
		const runtime = heldRuntime();
		const quietly = runtime.openQuietly();
		const link = new HostLink(runtime, join(scratch, "state"));
		const read = link.lastActivity();
		await until(
			"the prompt is up",
			() => runtime.tailscaleSignIn()?.kind === "waiting",
		);
		expect(await prompts()).toEqual(["open", "hold"]);
		await writeFile(join(tailscale, "approved"), "");
		expect(await read).toBeUndefined();
		expect(await quietly).toBe(true);
		expect(await prompts()).toEqual(["open", "hold"]);
	});
});
