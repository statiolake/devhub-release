/**
 * This computer wakes with a machine connected (`SshRuntime.resumed`): the
 * machine is asked once whether it still answers, over the connection that
 * slept, and only a connection with no answer is dropped and opened again
 * (`docs/decisions/remote-ssh.md`).
 *
 * The connection is the fake ssh's (`fakeSsh.fixture.ts`, `DEVHUB_FAKE_LINK`):
 * it can go dead under its master without anybody being told, be slow, or
 * find no host when it is made anew.
 */

import { lacksGo, needs } from "../../model/needs.testKit.js";
import { FAKE_TMUX } from "./sshRuntime.testKit.js";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { failureText, NamedFailure } from "../../model/failure.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { onMachineSilenceChanged, onRuntimeConnected } from "./connectivity.js";
import { FAKE_SSH, FAKE_SSH_VERSION } from "./fakeSsh.fixture.js";
import { standsOf } from "./machineStands.testKit.js";
import { SshRuntime, type SshRuntimeOptions } from "./ssh.js";

const CLI = fileURLToPath(new URL("../../../../../cli", import.meta.url));

/** Long enough for an answer over the fake connection, and short for a test. */
const ANSWER_MS = 1_500;

let bin: string;
const made: string[] = [];
const stops: (() => void)[] = [];
const runtimes: SshRuntime[] = [];

beforeAll(async () => {
	bin = await mkdtemp(join(tmpdir(), "devhub-fake-ssh-"));
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
});
afterAll(async () => {
	await rm(bin, { recursive: true, force: true });
});
afterEach(async () => {
	for (const stop of stops.splice(0)) stop();
	// Its connection too, which it opens again by itself: an ssh still running
	// writes in the directories below.
	await Promise.all(runtimes.splice(0).map((each) => each.dispose()));
	for (const each of made.splice(0))
		await rm(each, { recursive: true, force: true });
});

interface Machine {
	readonly runtime: SshRuntime;
	readonly home: string;
	/** Turn one of the connection's failings on, or off. */
	readonly link: (
		what: "dead" | "slow" | "unreachable" | "password",
		on: boolean | string,
	) => Promise<void>;
	/** How often its ssh was asked with `words`. */
	readonly asked: (words: RegExp) => Promise<number>;
}

async function machine(
	host = "build-box.example.com",
	options: Partial<SshRuntimeOptions> = {},
): Promise<Machine> {
	const home = await mkdtemp("/tmp/devhub-wake-");
	const sockets = makeSocketDir("wake");
	made.push(home, sockets);
	const failing = join(home, "link");
	await mkdir(failing);
	const log = join(home, "ssh.log");
	const runtime = new SshRuntime({
		host,
		controlDirectory: join(sockets, "c"),
		sshPath: join(bin, "ssh"),
		sshVersion: FAKE_SSH_VERSION,
		localEnvironment: {
			...process.env,
			SHELL: "/bin/sh",
			HOME: home,
			DEVHUB_FAKE_SSH_LOG: log,
			DEVHUB_FAKE_LINK: failing,
		},
		tmux: FAKE_TMUX,
		wakeAnswerMs: ANSWER_MS,
		...options,
	});
	runtimes.push(runtime);
	return {
		home,
		runtime,
		link: async (what, on) => {
			const file = join(failing, what);
			if (on === false) await rm(file, { force: true });
			else await writeFile(file, on === true ? "" : on);
		},
		asked: async (words) =>
			(await readFile(log, "utf8").catch(() => ""))
				.split("\n")
				.filter((line) => words.test(line)).length,
	};
}

function run(runtime: SshRuntime, argv: readonly string[], within = 20_000) {
	return runtime.exec({
		argv,
		deadline: OperationDeadline.in(within),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 4096,
			stderrBytes: 4096,
			overflow: { kind: "truncate" },
		},
	});
}

async function until(what: string, holds: () => boolean | Promise<boolean>) {
	const deadline = Date.now() + 10_000;
	while (!(await holds())) {
		if (Date.now() > deadline) throw new Error(`never: ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

const connected = (one: Machine) => () => one.runtime.reading().connected;
const EXIT = /-O exit/u;

describe("waking with a machine connected", () => {
	it("asks it, and drops nothing when it answers", async () => {
		const one = await machine();
		await run(one.runtime, ["true"]);
		one.runtime.resumed();
		// Asked before anything else goes over it.
		expect(one.runtime.reading().connected).toBe(false);
		await until("it answered", connected(one));
		expect(await one.asked(EXIT)).toBe(0);
		expect(one.runtime.silence()).toBeUndefined();
	});

	it("drops a connection with no answer, and opens another by itself", async () => {
		const one = await machine();
		await run(one.runtime, ["true"]);
		const back: string[] = [];
		stops.push(onRuntimeConnected((id) => back.push(id)));
		await one.link("dead", true);
		one.runtime.resumed();
		await until("it is shown not to answer", () => {
			return one.runtime.silence() !== undefined;
		});
		expect(one.runtime.silence()?.since).toBeTypeOf("number");
		await until("it was connected again", connected(one));
		expect(await one.asked(EXIT)).toBe(1);
		// What waits for the machine (its terminals above all) is told.
		expect(back).toEqual([one.runtime.id]);
		expect(one.runtime.silence()).toBeUndefined();
	});

	it("drops it whatever it carries: what was in flight fails, and is not sent again", async () => {
		const one = await machine();
		const arrived = join(one.home, "arrived");
		await run(one.runtime, ["true"]);
		// A command the machine has begun, and whose answer is still to come.
		const inFlight = run(one.runtime, [
			"/bin/sh",
			"-c",
			`echo once >> '${arrived}'; sleep 0.5; echo done`,
		]).then(
			() => undefined,
			(failure: unknown) => failure,
		);
		await until("it arrived", () => existsSync(arrived));
		await one.link("dead", true);
		expect(one.runtime.reading().muxSessionsHeld).toBeGreaterThan(0);
		one.runtime.resumed();
		const failure = await inFlight;
		// The machine's failure, which a held message reads as "may have
		// arrived" (`heldMessages.ts`), never an exit code of the command's.
		expect(failure).toBeInstanceOf(NamedFailure);
		expect((failure as NamedFailure).wire.code).toBe("machine_unavailable");
		expect(failureText(failure)).toContain("接続が切れました");
		await until("it was connected again", connected(one));
		expect((await run(one.runtime, ["cat", arrived])).stdout.toString()).toBe(
			"once\n",
		);
	});

	it("leaves a link that is only slow, and shows it silent meanwhile", async () => {
		const one = await machine("build-box.example.com", { wakeAnswerMs: 5_000 });
		await run(one.runtime, ["true"]);
		await one.link("slow", "1.6");
		one.runtime.resumed();
		await until("it is shown not to answer", () => {
			return one.runtime.silence()?.doing === "asking";
		});
		await until("it answered", connected(one));
		expect(await one.asked(EXIT)).toBe(0);
		expect(one.runtime.silence()).toBeUndefined();
	});

	it("waits for a network that returns late, and asks then", async () => {
		let network = false;
		const one = await machine("build-box.example.com", {
			online: () => network,
		});
		network = true;
		await run(one.runtime, ["true"]);
		network = false;
		// Nothing gets through while there is no network.
		await one.link("dead", true);
		one.runtime.resumed();
		await until("it waits for the network", () => {
			return one.runtime.silence()?.doing === "network";
		});
		// Longer than an answer may take: no answer could have come.
		await new Promise((resolve) => setTimeout(resolve, ANSWER_MS + 500));
		expect(await one.asked(EXIT)).toBe(0);
		await one.link("dead", false);
		network = true;
		await until("it answered", connected(one));
		expect(await one.asked(EXIT)).toBe(0);
	});

	it("asks again when the network went while it was being asked", async () => {
		let network = true;
		const one = await machine("build-box.example.com", {
			online: () => network,
		});
		await run(one.runtime, ["true"]);
		await one.link("dead", true);
		one.runtime.resumed();
		await new Promise((resolve) => setTimeout(resolve, 300));
		network = false;
		await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
		await one.link("dead", false);
		network = true;
		await until("it answered", connected(one));
		expect(await one.asked(EXIT)).toBe(0);
	});

	it("tells what waits on it when no network comes, and still asks later", async () => {
		let network = true;
		const one = await machine("build-box.example.com", {
			online: () => network,
			openTimeoutMs: 400,
		});
		await run(one.runtime, ["true"]);
		network = false;
		one.runtime.resumed();
		const failure = await run(one.runtime, ["true"]).then(
			() => undefined,
			(caught: unknown) => caught,
		);
		expect(failureText(failure)).toContain("ネットワークにつながっていない");
		network = true;
		await run(one.runtime, ["true"]);
		expect(await one.asked(EXIT)).toBe(0);
	});

	it("drops only the one of two machines that does not answer", async () => {
		const [one, other] = [
			await machine("one.example.com"),
			await machine("other.example.com"),
		];
		await run(one.runtime, ["true"]);
		await run(other.runtime, ["true"]);
		const moved = new Set<string>();
		stops.push(onMachineSilenceChanged((id) => moved.add(id)));
		await one.link("dead", true);
		one.runtime.resumed();
		other.runtime.resumed();
		await until("the other answered", connected(other));
		await until("the one was connected again", connected(one));
		expect(await one.asked(EXIT)).toBe(1);
		expect(await other.asked(EXIT)).toBe(0);
		expect([...moved]).toEqual([one.runtime.id]);
	});

	it("says it is connecting for as long as no host is found", async () => {
		const one = await machine();
		await run(one.runtime, ["true"]);
		await one.link("dead", true);
		await one.link("unreachable", true);
		one.runtime.resumed();
		await expect(run(one.runtime, ["true"])).rejects.toBeInstanceOf(
			NamedFailure,
		);
		expect(one.runtime.silence()?.doing).toBe("connecting");
		await one.link("unreachable", false);
		await run(one.runtime, ["true"]);
		expect(one.runtime.silence()).toBeUndefined();
	});
});

describe("a terminal on the connection of a machine that slept", () => {
	/** A terminal's stream over the connection, as the pty host starts one. */
	function attach(one: Machine) {
		const { launch, ended } = one.runtime.ptyPlan({
			file: "/bin/cat",
			args: [],
			pipes: true,
			cwd: one.home,
			cols: 80,
			rows: 24,
			pixelWidth: 0,
			pixelHeight: 0,
			env: {},
		});
		const child = spawn(launch.file, [...launch.args], {
			cwd: launch.cwd,
			env: launch.env,
			stdio: ["pipe", "pipe", "ignore"],
		});
		stops.push(() => child.kill("SIGKILL"));
		let said = "";
		child.stdout.on("data", (chunk: Buffer) => {
			said += chunk.toString("utf8");
		});
		const exit = new Promise<number | null>((resolve) => {
			child.on("exit", (code) => {
				ended();
				resolve(code);
			});
		});
		return {
			exit,
			echoes: async (word: string) => {
				child.stdin.write(`${word}\n`);
				await until(`it echoed ${word}`, () => said.includes(word));
			},
		};
	}

	it("does not keep a connection that does not answer, and is attached again over the next", async () => {
		const one = await machine();
		// Its login environment is read before a terminal is opened on it.
		await one.runtime.home();
		const terminal = attach(one);
		await terminal.echoes("before");
		expect(one.runtime.reading().muxSessionsHeld).toBe(1);
		await one.link("dead", true);
		one.runtime.resumed();
		// The view ends with its connection, which is what its page hears.
		expect(await terminal.exit).toBe(255);
		await until("it was connected again", connected(one));
		expect(one.runtime.reading().muxSessionsHeld).toBe(0);
		await attach(one).echoes("after");
	});

	it("keeps it when the machine answers", async () => {
		const one = await machine();
		await one.runtime.home();
		const terminal = attach(one);
		await terminal.echoes("before");
		one.runtime.resumed();
		await until("it answered", connected(one));
		await terminal.echoes("after");
		expect(await one.asked(EXIT)).toBe(0);
	});
});

describe("a machine that stops answering while this computer is awake", () => {
	it("is asked again by itself until it answers, with nothing else asked of it", async () => {
		const one = await machine("build-box.example.com", { askAgainMs: 100 });
		await run(one.runtime, ["true"]);
		await one.link("dead", true);
		await one.link("unreachable", true);
		one.runtime.resumed();
		await until("it is connecting", () => {
			return one.runtime.silence()?.doing === "connecting";
		});
		await one.link("unreachable", false);
		await until("it answered", () => one.runtime.silence() === undefined);
		expect(one.runtime.reading().connected).toBe(true);
	});

	it("is not silent for one command that took too long", async () => {
		const one = await machine();
		await run(one.runtime, ["true"]);
		const told: string[] = [];
		stops.push(onMachineSilenceChanged((id) => told.push(id)));
		await expect(run(one.runtime, ["sleep", "5"], 300)).rejects.toThrow();
		await until("it was asked, and answered", connected(one));
		expect(told).toEqual([]);
	});

	it("is asked after a command with no answer that began in the moment of the last one", async () => {
		const one = await machine();
		await run(one.runtime, ["true"]);
		// One moment for both: the answer before, and the start of the command
		// that has none. Its deadline is told by the clock, so the clock runs on
		// once the command is with ssh.
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		let slow: Promise<unknown>;
		try {
			await run(one.runtime, ["true"]);
			slow = run(one.runtime, ["sleep", "5"], 300);
			slow.catch(() => undefined);
			await vi.waitFor(
				async () => expect(await one.asked(/sleep/u)).toBeGreaterThan(0),
				{
					timeout: 10_000,
				},
			);
		} finally {
			clock.mockRestore();
		}
		await expect(slow).rejects.toThrow();
		await until("it was asked, and answered", connected(one));
	});

	it("is silent once it does not answer the question either, and nothing is dropped", async () => {
		const one = await machine("build-box.example.com", { askAgainMs: 100 });
		await run(one.runtime, ["true"]);
		await one.link("dead", true);
		await expect(run(one.runtime, ["true"], 300)).rejects.toThrow();
		await until("it is shown not to answer", () => {
			return one.runtime.silence()?.doing === "asking";
		});
		await one.link("dead", false);
		await until("it answered", () => one.runtime.silence() === undefined);
		expect(await one.asked(EXIT)).toBe(0);
	});
});

/**
 * What the askpass says of an opening, as `SshSecrets.opening` does:
 * `answer` is the person's, given once ssh has been refused for want of it
 * and before another ssh is run with it.
 */
function secrets(asks: boolean[], answer: () => void) {
	return {
		connection: () => ({ askpass: true, environment: {} }),
		opening: (_host: string, may: () => boolean) => {
			// The fake is refused for want of a password: ssh asked for one.
			const asked = may();
			asks.push(asked);
			let again = asked;
			return {
				standing: () => false,
				again: () => {
					if (!again) return false;
					again = false;
					answer();
					return true;
				},
				unasked: () => !asked,
				end: () => undefined,
			};
		},
	};
}

describe("a connection opened again needs a password", () => {
	it("asks nobody by itself, whoever waits on it, and asks once the person says to", async () => {
		const asks: boolean[] = [];
		const one: Machine = await machine("build-box.example.com", {
			secrets: secrets(asks, () => {
				rmSync(join(one.home, "link", "password"));
			}),
		});
		// The first opening is the person's: they opened the Workspace.
		await run(one.runtime, ["true"]);
		expect(asks).toEqual([true]);
		await one.link("dead", true);
		await one.link("password", true);
		one.runtime.resumed();
		// A round joins the opening: it is not the person.
		await expect(run(one.runtime, ["true"])).rejects.toThrow("接続する");
		expect(asks.slice(1)).toEqual([false]);
		expect(one.runtime.silence()?.doing).toBe("person");
		// Nothing is tried again meanwhile: each try is a refused login.
		const tried = await one.asked(/exit 0/u);
		await expect(run(one.runtime, ["true"])).rejects.toBeInstanceOf(
			NamedFailure,
		);
		expect(await one.asked(/exit 0/u)).toBe(tried);
		await one.runtime.reach();
		expect(asks.at(-1)).toBe(true);
		expect(one.runtime.silence()).toBeUndefined();
	});
});

describe("how a machine is told to stand", () => {
	const told = (one: Machine): readonly string[] => {
		const stands = standsOf(one.runtime);
		stops.push(stands.stop);
		return stands.told;
	};

	it("as it is connected to, and through a wake it answers after", async () => {
		const one = await machine();
		const stands = told(one);
		expect(one.runtime.reading().connected).toBe(false);
		expect(one.runtime.silence()).toBeUndefined();
		await run(one.runtime, ["true"]);
		expect(stands).toEqual(["connected"]);
		one.runtime.resumed();
		expect(one.runtime.reading().connected).toBe(false);
		await until("it answered", connected(one));
		expect(stands).toEqual(["connected"]);
	});

	it("as nobody has ever reached it", async () => {
		const one = await machine();
		const stands = told(one);
		await one.link("unreachable", true);
		await expect(run(one.runtime, ["true"])).rejects.toBeInstanceOf(
			NamedFailure,
		);
		expect(one.runtime.silence()).toEqual({
			since: undefined,
			doing: "connecting",
		});
		await one.link("unreachable", false);
		await run(one.runtime, ["true"]);
		expect(stands).toEqual(["connecting", "answers", "connected"]);
	});

	it("as a wake finds it gone, a password is wanted, and the person gives it", async () => {
		const one: Machine = await machine("build-box.example.com", {
			secrets: secrets([], () => {
				rmSync(join(one.home, "link", "password"));
			}),
		});
		await run(one.runtime, ["true"]);
		const stands = told(one);
		await one.link("dead", true);
		await one.link("password", true);
		one.runtime.resumed();
		await until("it waits on the person", () => {
			return one.runtime.silence()?.doing === "person";
		});
		await one.runtime.reach();
		await until("it answered", connected(one));
		expect(stands).toEqual([
			"asking",
			"connecting",
			"person",
			"connecting",
			"answers",
			"connected",
		]);
	});

	it("as it is let go of while it does not answer: of nothing more", async () => {
		const one = await machine();
		await run(one.runtime, ["true"]);
		const stands = told(one);
		await one.link("dead", true);
		await one.link("unreachable", true);
		one.runtime.resumed();
		await until("it is connecting", () => {
			return one.runtime.silence()?.doing === "connecting";
		});
		await one.runtime.dispose();
		expect(one.runtime.reading().connected).toBe(false);
		expect(one.runtime.silence()).toBeUndefined();
		expect(stands).toEqual(["asking", "connecting", "answers"]);
	});
});

describe("waking with the hub on", needs(lacksGo()), () => {
	let devhub: Buffer;

	beforeAll(async () => {
		const at = join(bin, "devhub");
		execFileSync("go", ["build", "-o", at, "."], {
			cwd: CLI,
			env: { ...process.env, CGO_ENABLED: "0" },
			stdio: "ignore",
		});
		devhub = await readFile(at);
	}, 120_000);

	const withHub = async (): Promise<Machine> => {
		const one = await machine("build-box.example.com", {
			hub: true,
			devhub: {
				tool: "devhub",
				version: "0123456789ab",
				directory: ".devhub-server/devhub",
				tarball: () =>
					Promise.resolve({
						bytes: devhub,
						format: "binary",
						topLevelDirectory: "",
						verifiedSha256: "0".repeat(64),
					}),
			},
		});
		// The hub is made ready by the first command, behind it.
		await until("the hub carries the commands", async () => {
			await run(one.runtime, ["true"]);
			return (await one.asked(/__hub/u)) > 0;
		});
		return one;
	};

	it("asks through what the hub holds, and drops nothing when it answers", async () => {
		const one = await withHub();
		// Held for as long as the hub is routed through.
		expect(one.runtime.reading().muxSessionsHeld).toBeGreaterThan(0);
		one.runtime.resumed();
		await until("it answered", connected(one));
		expect(await one.asked(EXIT)).toBe(0);
		expect(await one.asked(/__hub/u)).toBe(1);
		await run(one.runtime, ["true"]);
	});

	it("drops the hub with a connection that does not answer, and starts one on the next", async () => {
		const one = await withHub();
		const arrived = join(one.home, "arrived");
		const inFlight = run(one.runtime, [
			"/bin/sh",
			"-c",
			`echo once >> '${arrived}'; sleep 0.5; echo done`,
		]).then(
			() => undefined,
			(failure: unknown) => failure,
		);
		await until("it arrived", () => existsSync(arrived));
		await one.link("dead", true);
		one.runtime.resumed();
		const failure = await inFlight;
		expect((failure as NamedFailure).wire.code).toBe("machine_unavailable");
		await until("it was connected again", connected(one));
		expect(await one.asked(EXIT)).toBe(1);
		expect((await run(one.runtime, ["cat", arrived])).stdout.toString()).toBe(
			"once\n",
		);
		expect(await one.asked(/__hub/u)).toBe(2);
	});
});
